import * as assert from "assert";
import { X509Certificate } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { suite, test, setup, teardown, afterEach } from "mocha";
import { DashboardSettingsSync } from "../../ui/DashboardSettingsSync";
import { DashboardMessageRouter } from "../../ui/DashboardMessageRouter";
import { CtrlYokeMCPServer } from "../../mcp-server";
import { ensureMcpStorageInitialized } from "../helpers/mcpStorage";
import {
  CAPABILITIES_FILE,
  CTRLYOKE_DIR,
  MESSAGE_TYPES,
  HARNESS_IDS,
  STATUS_LINE_HARNESS_IDS,
  PROMPT_PROPERTIES,
  PERMISSION_MODES,
  HEADLESS_APPROVAL_POLICIES,
  SANDBOX_MODES,
  PANEL_CLIENT_ID,
  SETTING_PATHS,
  SETTING_SCOPES,
  type SettingWriteScope,
  type StatusLineHarnessId,
  WORKFLOW_VIEW_ADDRESS_KIND,
  TRUST_DECISIONS,
  DASHBOARD_HOST_CAPABILITIES,
} from "../../types/DashboardConstants";
import { MCP_LIST_HARNESSES_TOOL_NAME } from "../../utils/McpToolDefinitions";
import type {
  CapabilitiesFile,
  CapabilitiesModel,
} from "../../types/CapabilitiesTypes";
import type { WorkflowKey } from "../../types/CtrlYokeTypes";
import type { TerminalFontFamilySource } from "../../core/HostPorts";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../../config/ExternalRootsTrustStore";
import {
  ConfigurationUtils,
  CONFIG_KEYS,
} from "../../utils/ConfigurationUtils";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import type { StatusLineHarnessSettings } from "../../types/CtrlYokeSettings";
import { DEFAULT_STATUS_LINE_FORMAT } from "../../utils/StatuslineFormat";
import {
  StatuslineManager,
  type StatuslineManagerLike,
} from "../../core/harness/shared/StatuslineManager";
import { CodexHarnessAdapter } from "../../core/harness/codex/CodexHarnessAdapter";
import { VsCodeDashboardHostActions } from "../../platform/VsCodeDashboardHostActions";
import { snapshotProperty } from "../helpers/propertySnapshot";
import {
  isolateExternalRoots,
  type IsolatedExternalRoots,
} from "../helpers/isolatedExternalRoots";
import { FileLockTimeoutError } from "../../utils/FileLockUtils";

function nodeSettingsHost(
  workspaceRoot?: string,
  selectWorkspacePath?: (request: any) => Promise<string | undefined>,
  actions?: any
) {
  return {
    getWorkspaceRoot: () => workspaceRoot,
    getNamedRoots: () =>
      workspaceRoot
        ? [{ name: path.basename(workspaceRoot), fsPath: workspaceRoot }]
        : [],
    selectWorkspacePath,
    actions,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeOrchestrator(
  workingFilePath: string | undefined,
  viewFilePath: string | null = null
) {
  const orchestrator: any = {
    getViewAddress: (_clientId: string) => null,
    getViewFilePath: (_clientId: string) => viewFilePath,
    getQueueState: (_clientId: string) => ({ workingFilePath }),
    viewsInlineProjection: (clientId: string) =>
      orchestrator.getViewAddress(clientId)?.kind ===
      WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    getViewDefinition: async () => null,
  };
  return orchestrator;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

suite("DashboardSettingsSync", () => {
  const codexInstallCommand = new CodexHarnessAdapter().config.installCommand;
  const tempPaths: string[] = [];
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator"
  );

  function tempFile(name?: string): string {
    const p = path.join(
      os.tmpdir(),
      `cy-wss-${name ?? Date.now()}-${Math.random().toString(36).slice(2)}.json`
    );
    tempPaths.push(p);
    return p;
  }

  afterEach(async () => {
    if (originalNavigatorDescriptor) {
      Object.defineProperty(
        globalThis,
        "navigator",
        originalNavigatorDescriptor
      );
    }
    for (const p of tempPaths.splice(0)) {
      try {
        await fs.rm(p, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  });

  function tempDir(name?: string): string {
    const p = path.join(
      os.tmpdir(),
      `cy-wss-${name ?? Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    tempPaths.push(p);
    return p;
  }

  suite("disable statusline tracking", () => {
    class FakeStatuslineManager implements StatuslineManagerLike {
      readonly uninstallCalls: Array<{
        workspaceRoot: string;
        restoreCustomCommand: boolean;
      }> = [];

      constructor(readonly settings: StatusLineHarnessSettings) {}

      getSettings(): StatusLineHarnessSettings {
        return this.settings;
      }

      async uninstall(
        workspaceRoot: string,
        restoreCustomCommand: boolean
      ): Promise<void> {
        this.uninstallCalls.push({ workspaceRoot, restoreCustomCommand });
      }
    }

    function makeSync(
      managers: Partial<Record<StatusLineHarnessId, FakeStatuslineManager>>,
      messages: unknown[],
      feedback: unknown[] = []
    ): DashboardSettingsSync {
      const sync = new DashboardSettingsSync(
        (message) => messages.push(message),
        () =>
          ({
            getUserFeedbackSink: () => ({
              notify: (message: unknown) => feedback.push(message),
            }),
          }) as any,
        undefined,
        (harnessId) => {
          const manager = managers[harnessId];
          if (!manager) {
            throw new Error(`missing fake manager for ${harnessId}`);
          }
          return manager;
        },
        undefined,
        nodeSettingsHost(process.cwd())
      );
      return sync;
    }

    test("disables both supported harnesses with restore and delete choices", async () => {
      const originalSet = configService.set;
      const writes: Array<{ key: string; value: unknown; scope: string }> = [];

      try {
        configService.set = (async (key, value, scope) => {
          writes.push({ key, value, scope });
        }) as typeof configService.set;

        for (const [harnessId, restoreCustomCommand] of [
          [HARNESS_IDS.CLAUDE_CLI, true],
          [HARNESS_IDS.ANTIGRAVITY_CLI, false],
        ] as const) {
          const manager = new FakeStatuslineManager({
            enabled: true,
            customCommand: "node user-statusline.js",
            useCtrlyokeStyle: true,
            format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({
              ...segment,
            })),
          });
          const messages: unknown[] = [];
          const sync = makeSync({ [harnessId]: manager }, messages);
          let refreshCount = 0;
          sync.handleGlobalSettingsLoadRequest = async () => {
            refreshCount++;
          };

          await sync.handleDisableStatusLineTracking({
            type: MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
            harnessId,
            restoreCustomCommand,
          });

          assert.strictEqual(manager.uninstallCalls.length, 1);
          assert.strictEqual(
            manager.uninstallCalls[0].restoreCustomCommand,
            restoreCustomCommand
          );
          assert.strictEqual(refreshCount, 1);
          assert.deepStrictEqual(messages, [
            {
              type: MESSAGE_TYPES.GLOBAL_SETTING_UPDATED,
              path: `${CONFIG_KEYS.STATUS_LINE}.byHarness.${StatuslineManager.statusLineHarnessIdForHarness(harnessId)}`,
              value: {
                enabled: false,
                customCommand: "node user-statusline.js",
                useCtrlyokeStyle: true,
                format: DEFAULT_STATUS_LINE_FORMAT,
              },
              source: "user",
            },
          ]);
        }
      } finally {
        configService.set = originalSet;
      }

      assert.deepStrictEqual(
        writes.map(({ key, value, scope }) => ({
          key,
          value,
          scope,
        })),
        [
          {
            key: `${CONFIG_KEYS.STATUS_LINE}.byHarness.claude-cli`,
            value: {
              enabled: false,
              customCommand: "node user-statusline.js",
              useCtrlyokeStyle: true,
              format: DEFAULT_STATUS_LINE_FORMAT,
            },
            scope: "user",
          },
          {
            key: `${CONFIG_KEYS.STATUS_LINE}.byHarness.antigravity-cli`,
            value: {
              enabled: false,
              customCommand: "node user-statusline.js",
              useCtrlyokeStyle: true,
              format: DEFAULT_STATUS_LINE_FORMAT,
            },
            scope: "user",
          },
        ]
      );
    });

    test("rolls back the enabled setting and reports a harness-file failure", async () => {
      const originalSet = configService.set;
      const writes: Array<{ value: unknown; scope: string }> = [];
      const feedback: unknown[] = [];
      const manager = new FakeStatuslineManager({
        enabled: true,
        customCommand: "node user-statusline.js",
        useCtrlyokeStyle: false,
        format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
      });
      manager.uninstall = async () => {
        throw new Error("settings file is locked");
      };
      const messages: unknown[] = [];
      const sync = makeSync(
        { [HARNESS_IDS.CLAUDE_CLI]: manager },
        messages,
        feedback
      );
      let refreshCount = 0;
      sync.handleGlobalSettingsLoadRequest = async () => {
        refreshCount++;
      };

      try {
        configService.set = (async (_key, value, scope) => {
          writes.push({ value, scope });
        }) as typeof configService.set;

        await sync.handleDisableStatusLineTracking({
          type: MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
          harnessId: HARNESS_IDS.CLAUDE_CLI,
          restoreCustomCommand: true,
        });
      } finally {
        configService.set = originalSet;
      }

      assert.strictEqual(refreshCount, 0);
      assert.deepStrictEqual(messages, []);
      assert.deepStrictEqual(writes, [
        {
          value: {
            enabled: false,
            customCommand: "node user-statusline.js",
            useCtrlyokeStyle: false,
            format: DEFAULT_STATUS_LINE_FORMAT,
          },
          scope: "user",
        },
        {
          value: {
            enabled: true,
            customCommand: "node user-statusline.js",
            useCtrlyokeStyle: false,
            format: DEFAULT_STATUS_LINE_FORMAT,
          },
          scope: "user",
        },
      ]);
      assert.strictEqual(feedback.length, 1);
      assert.match(
        (feedback[0] as { message: string }).message,
        /tracking remains enabled/
      );
    });

    test("reports a config failure without touching the harness file", async () => {
      const originalSet = configService.set;
      const feedback: unknown[] = [];
      const manager = new FakeStatuslineManager({
        enabled: true,
        customCommand: "node user-statusline.js",
        useCtrlyokeStyle: true,
        format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
      });
      const sync = makeSync(
        { [HARNESS_IDS.ANTIGRAVITY_CLI]: manager },
        [],
        feedback
      );

      try {
        configService.set = (async () => {
          throw new Error("user settings unavailable");
        }) as typeof configService.set;

        await sync.handleDisableStatusLineTracking({
          type: MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
          harnessId: HARNESS_IDS.ANTIGRAVITY_CLI,
          restoreCustomCommand: false,
        });
      } finally {
        configService.set = originalSet;
      }

      assert.strictEqual(manager.uninstallCalls.length, 0);
      assert.strictEqual(feedback.length, 1);
      assert.match(
        (feedback[0] as { message: string }).message,
        /Could not disable statusline tracking/
      );
    });

    test("rejects unsupported harness ids without changing config or files", async () => {
      const originalSet = configService.set;
      const writes: unknown[] = [];
      const feedback: unknown[] = [];
      const manager = new FakeStatuslineManager({
        enabled: true,
        customCommand: "node user-statusline.js",
        useCtrlyokeStyle: true,
        format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
      });
      const sync = makeSync(
        { [HARNESS_IDS.CLAUDE_CLI]: manager },
        [],
        feedback
      );

      try {
        configService.set = (async (...args: unknown[]) => {
          writes.push(args);
        }) as typeof configService.set;

        await sync.handleDisableStatusLineTracking({
          type: MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
          harnessId: HARNESS_IDS.CODEX_CLI,
          restoreCustomCommand: false,
        } as any);
      } finally {
        configService.set = originalSet;
      }

      assert.deepStrictEqual(writes, []);
      assert.strictEqual(manager.uninstallCalls.length, 0);
      assert.strictEqual(feedback.length, 1);
    });
  });

  suite("statusline format mode", () => {
    test("seeds only default provider formats when enabling per-harness mode", async () => {
      const sharedFormat = DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({
        ...segment,
      }));
      sharedFormat[0] = { type: "literal", text: "shared" };
      const customizedFormat = DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({
        ...segment,
      }));
      customizedFormat[0] = { type: "literal", text: "customized" };
      const providerSettings = {
        [STATUS_LINE_HARNESS_IDS.CLAUDE]: {
          enabled: true,
          customCommand: "",
          useCtrlyokeStyle: true,
          format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
        },
        [STATUS_LINE_HARNESS_IDS.ANTIGRAVITY]: {
          enabled: true,
          customCommand: "",
          useCtrlyokeStyle: true,
          format: customizedFormat,
        },
        [STATUS_LINE_HARNESS_IDS.COPILOT]: {
          enabled: true,
          customCommand: "",
          useCtrlyokeStyle: true,
          format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
        },
        [STATUS_LINE_HARNESS_IDS.QWEN]: {
          enabled: true,
          customCommand: "",
          useCtrlyokeStyle: true,
          format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
        },
      };
      const modeWrites: boolean[] = [];
      const providerWrites: Array<{
        provider: StatusLineHarnessId;
        format: StatusLineHarnessSettings["format"];
      }> = [];
      const originals = {
        isUseDifferentFormatPerHarness:
          ConfigurationUtils.isUseDifferentFormatPerHarness,
        getSharedStatusLineFormat: ConfigurationUtils.getSharedStatusLineFormat,
        getStatusLineHarnessSettings:
          ConfigurationUtils.getStatusLineHarnessSettings,
        setUseDifferentFormatPerHarness:
          ConfigurationUtils.setUseDifferentFormatPerHarness,
        setStatusLineHarnessSettings:
          ConfigurationUtils.setStatusLineHarnessSettings,
      };

      try {
        ConfigurationUtils.isUseDifferentFormatPerHarness = () => false;
        ConfigurationUtils.getSharedStatusLineFormat = () => sharedFormat;
        ConfigurationUtils.getStatusLineHarnessSettings = (provider) =>
          providerSettings[provider];
        ConfigurationUtils.setUseDifferentFormatPerHarness = async (value) => {
          modeWrites.push(value);
        };
        ConfigurationUtils.setStatusLineHarnessSettings = async (
          provider,
          settings
        ) => {
          providerWrites.push({ provider, format: settings.format });
        };

        const sync = new DashboardSettingsSync(
          () => {},
          () => undefined
        );
        await sync.handleSetStatusLineFormatMode({
          type: MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE,
          useDifferentFormatPerHarness: true,
        });
      } finally {
        Object.assign(ConfigurationUtils, originals);
      }

      assert.deepStrictEqual(modeWrites, [true]);
      assert.deepStrictEqual(
        providerWrites.map(({ provider }) => provider),
        [
          STATUS_LINE_HARNESS_IDS.CLAUDE,
          STATUS_LINE_HARNESS_IDS.COPILOT,
          STATUS_LINE_HARNESS_IDS.QWEN,
        ]
      );
      assert.deepStrictEqual(providerWrites[0].format, sharedFormat);
      assert.strictEqual(
        JSON.stringify(
          providerSettings[STATUS_LINE_HARNESS_IDS.ANTIGRAVITY].format
        ),
        JSON.stringify(customizedFormat)
      );
    });

    test("gives each seeded provider its own shared-format array", async () => {
      const sharedFormat = DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({
        ...segment,
      }));
      const providerWrites: StatusLineHarnessSettings["format"][] = [];
      const originals = {
        isUseDifferentFormatPerHarness:
          ConfigurationUtils.isUseDifferentFormatPerHarness,
        getSharedStatusLineFormat: ConfigurationUtils.getSharedStatusLineFormat,
        getStatusLineHarnessSettings:
          ConfigurationUtils.getStatusLineHarnessSettings,
        setUseDifferentFormatPerHarness:
          ConfigurationUtils.setUseDifferentFormatPerHarness,
        setStatusLineHarnessSettings:
          ConfigurationUtils.setStatusLineHarnessSettings,
      };

      try {
        ConfigurationUtils.isUseDifferentFormatPerHarness = () => false;
        ConfigurationUtils.getSharedStatusLineFormat = () => sharedFormat;
        ConfigurationUtils.getStatusLineHarnessSettings = () => ({
          enabled: true,
          customCommand: "",
          useCtrlyokeStyle: true,
          format: DEFAULT_STATUS_LINE_FORMAT.map((segment) => ({ ...segment })),
        });
        ConfigurationUtils.setUseDifferentFormatPerHarness = async () => {};
        ConfigurationUtils.setStatusLineHarnessSettings = async (
          _provider,
          settings
        ) => {
          providerWrites.push(settings.format);
        };

        const sync = new DashboardSettingsSync(
          () => {},
          () => undefined
        );
        await sync.handleSetStatusLineFormatMode({
          type: MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE,
          useDifferentFormatPerHarness: true,
        });
      } finally {
        Object.assign(ConfigurationUtils, originals);
      }

      assert.strictEqual(providerWrites.length, 4);
      assert.notStrictEqual(providerWrites[0], providerWrites[1]);
      assert.notStrictEqual(providerWrites[0], sharedFormat);
      assert.notStrictEqual(providerWrites[1], sharedFormat);
    });

    test("writes only the boolean when returning to shared mode", async () => {
      const writes: boolean[] = [];
      const originals = {
        isUseDifferentFormatPerHarness:
          ConfigurationUtils.isUseDifferentFormatPerHarness,
        getSharedStatusLineFormat: ConfigurationUtils.getSharedStatusLineFormat,
        getStatusLineHarnessSettings:
          ConfigurationUtils.getStatusLineHarnessSettings,
        setUseDifferentFormatPerHarness:
          ConfigurationUtils.setUseDifferentFormatPerHarness,
      };

      try {
        ConfigurationUtils.isUseDifferentFormatPerHarness = () => true;
        ConfigurationUtils.getSharedStatusLineFormat = () => {
          throw new Error("shared format should not be read");
        };
        ConfigurationUtils.getStatusLineHarnessSettings = () => {
          throw new Error("provider settings should not be read");
        };
        ConfigurationUtils.setUseDifferentFormatPerHarness = async (value) => {
          writes.push(value);
        };

        const sync = new DashboardSettingsSync(
          () => {},
          () => undefined
        );
        await sync.handleSetStatusLineFormatMode({
          type: MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE,
          useDifferentFormatPerHarness: false,
        });
      } finally {
        Object.assign(ConfigurationUtils, originals);
      }

      assert.deepStrictEqual(writes, [false]);
    });

    test("rejects a non-boolean payload without writing", async () => {
      let writes = 0;
      const originalSet = ConfigurationUtils.setUseDifferentFormatPerHarness;

      try {
        ConfigurationUtils.setUseDifferentFormatPerHarness = async () => {
          writes++;
        };

        const sync = new DashboardSettingsSync(
          () => {},
          () => undefined
        );
        await sync.handleSetStatusLineFormatMode({
          type: MESSAGE_TYPES.SET_STATUS_LINE_FORMAT_MODE,
          useDifferentFormatPerHarness: "true",
        } as any);
      } finally {
        ConfigurationUtils.setUseDifferentFormatPerHarness = originalSet;
      }

      assert.strictEqual(writes, 0);
    });
  });

  suite("notifyHarnessAvailability", () => {
    test("should forward provider install guidance with availability updates", () => {
      const messages: any[] = [];
      const sync = new DashboardSettingsSync(
        (message) => messages.push(message),
        () => undefined
      );

      sync.notifyHarnessAvailability(HARNESS_IDS.CODEX_CLI, {
        available: false,
        installCommand: codexInstallCommand,
      });

      const update = messages.find(
        (message) => message.type === MESSAGE_TYPES.HARNESS_STATUS_UPDATE
      );
      assert.deepStrictEqual(update.data.harnessStatus[HARNESS_IDS.CODEX_CLI], {
        available: false,
        status: "unavailable",
        installCommand: codexInstallCommand,
      });
    });

    test("publishes the shared capability snapshot after refreshing a harness", async () => {
      const messages: any[] = [];
      const snapshot = {
        schemaVersion: 1,
        enabledDomains: ["permissions"],
        harnesses: {},
      };
      let refreshed: string | undefined;
      const sync = new DashboardSettingsSync(
        (message) => messages.push(message),
        () =>
          ({
            getCompatibilityRegistry: () => ({
              refresh: async (harnessId: string) => {
                refreshed = harnessId;
              },
              getSnapshot: async () => snapshot,
            }),
          }) as any
      );

      await sync.sendHarnessCapabilitySnapshot(
        (message) => messages.push(message),
        HARNESS_IDS.CODEX_CLI
      );

      assert.strictEqual(refreshed, HARNESS_IDS.CODEX_CLI);
      assert.deepStrictEqual(
        messages.find(
          (message) =>
            message.type === MESSAGE_TYPES.HARNESS_CAPABILITY_SNAPSHOT
        ),
        {
          type: MESSAGE_TYPES.HARNESS_CAPABILITY_SNAPSHOT,
          data: { snapshot },
        }
      );
    });

    test("round-trips per-model reasoning efforts through capabilities.json", async () => {
      const workspaceRoot = tempDir("capabilities-efforts");
      await ensureMcpStorageInitialized(workspaceRoot);
      const capabilitiesPath = path.join(
        workspaceRoot,
        CTRLYOKE_DIR,
        CAPABILITIES_FILE
      );
      await fs.mkdir(path.dirname(capabilitiesPath), { recursive: true });
      const sync = new DashboardSettingsSync(
        () => {},
        () => undefined,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot)
      );
      await sync.refreshCapabilitiesFile({
        [HARNESS_IDS.CODEX_CLI]: [
          {
            value: "gpt-6.3-astra",
            label: "GPT",
            reasoningEfforts: ["low", "high", "ultra"],
            defaultReasoningEffort: "low",
          },
          { value: "plain", label: "Plain" },
        ],
      });
      const written = JSON.parse(
        await fs.readFile(capabilitiesPath, "utf8")
      ) as CapabilitiesFile;
      const codex = written.harnesses.find(
        (harness) => harness.id === HARNESS_IDS.CODEX_CLI
      );
      assert.deepStrictEqual(codex?.models, [
        {
          value: "gpt-6.3-astra",
          label: "GPT",
          reasoningEfforts: ["low", "high", "ultra"],
          defaultReasoningEffort: "low",
        },
        { value: "plain", label: "Plain" },
      ]);
    });

    test("writes a capabilities file readable by the MCP server", async () => {
      const originalWorkingFile = process.env.CTRLYOKE_WORKING_FILE;
      const workspaceRoot = tempDir("capabilities-contract");
      await ensureMcpStorageInitialized(workspaceRoot);
      const workflowKey =
        "capabilities-contract-2026-01-01T00-00-00" as WorkflowKey;
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      const runFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      const capabilitiesPath = path.join(
        workspaceRoot,
        CTRLYOKE_DIR,
        CAPABILITIES_FILE
      );

      try {
        await fs.mkdir(path.dirname(runFilePath), { recursive: true });
        await fs.writeFile(
          WorkflowPaths.descriptorPath(workspaceRoot, workflowKey),
          JSON.stringify({
            schemaVersion: 1,
            workflowKey,
            workflowName: "Capabilities contract",
            isFavorite: false,
            createdAt: 1,
            lastModifiedAt: 1,
            latestRunRef: runRef,
            nextRunId: 2,
            revision: 1,
          })
        );
        await fs.writeFile(
          runFilePath,
          JSON.stringify({
            workflowName: "Capabilities contract",
            startedAt: 1,
            lastModifiedAt: 1,
            definitionRevision: 1,
            steps: [],
            _runtime: { currentIndex: 0, executionState: "idle" },
          })
        );
        process.env.CTRLYOKE_WORKING_FILE = runFilePath;
        await fs.mkdir(path.dirname(capabilitiesPath), { recursive: true });

        const sync = new DashboardSettingsSync(
          () => {},
          () => undefined,
          undefined,
          undefined,
          undefined,
          nodeSettingsHost(workspaceRoot)
        );
        sync.notifyHarnessAvailability(HARNESS_IDS.CODEX_CLI, {
          available: true,
          installCommand: "",
        });

        let writtenCapabilities: CapabilitiesFile | undefined;
        for (let attempt = 0; attempt < 20; attempt++) {
          try {
            writtenCapabilities = JSON.parse(
              await fs.readFile(capabilitiesPath, "utf8")
            );
            break;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }

        assert.ok(writtenCapabilities);
        const codex = writtenCapabilities.harnesses.find(
          (harness) => harness.id === HARNESS_IDS.CODEX_CLI
        );
        assert.ok(codex);
        assert.strictEqual(codex.available, true);
        assert.ok(codex.models.every((model) => model.value && model.label));

        const result = await new CtrlYokeMCPServer({
          workspaceRoot,
        }).invokeTool(MCP_LIST_HARNESSES_TOOL_NAME, {});
        const response = JSON.parse(
          (result as { content: Array<{ text: string }> }).content[0].text
        ) as {
          generatedAt: number;
          harnesses: Array<{
            id: string;
            displayName: string;
            available: boolean;
            models: string[];
          }>;
        };

        assert.strictEqual(
          response.generatedAt,
          writtenCapabilities.generatedAt
        );
        // `usage` and `modelFamilies` are optional additions to each entry;
        // this contract is about the fields that were always there.
        assert.deepStrictEqual(
          response.harnesses.map(({ id, displayName, available, models }) => ({
            id,
            displayName,
            available,
            models,
          })),
          [
            {
              id: codex.id,
              displayName: codex.displayName,
              available: true,
              models: codex.models.map((model) => model.value),
            },
          ]
        );
      } finally {
        if (originalWorkingFile === undefined) {
          delete process.env.CTRLYOKE_WORKING_FILE;
        } else {
          process.env.CTRLYOKE_WORKING_FILE = originalWorkingFile;
        }
      }
    });

    test("serializes atomic capabilities refreshes in call order", async () => {
      const workspaceRoot = tempDir("capabilities-serialized");
      await ensureMcpStorageInitialized(workspaceRoot);
      const capabilitiesPath = path.join(
        workspaceRoot,
        CTRLYOKE_DIR,
        CAPABILITIES_FILE
      );
      await fs.mkdir(path.dirname(capabilitiesPath), { recursive: true });
      const sync = new DashboardSettingsSync(
        () => {},
        () => undefined,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot)
      );
      const syncInternals = sync as unknown as {
        writeCapabilities: (
          workspaceRoot: string,
          modelOptions: Record<string, CapabilitiesModel[]>
        ) => Promise<void>;
      };
      const originalWriteCapabilities = syncInternals.writeCapabilities;
      let writeCalls = 0;
      let releaseFirstWrite!: () => void;
      let firstWriteStarted!: () => void;
      const firstWriteGate = new Promise<void>((resolve) => {
        releaseFirstWrite = resolve;
      });
      const firstWriteEntered = new Promise<void>((resolve) => {
        firstWriteStarted = resolve;
      });
      syncInternals.writeCapabilities = async (root, modelOptions) => {
        writeCalls++;
        if (writeCalls === 1) {
          firstWriteStarted();
          await firstWriteGate;
        }
        await originalWriteCapabilities.call(sync, root, modelOptions);
      };

      try {
        const firstRefresh = sync.refreshCapabilitiesFile({
          [HARNESS_IDS.CLAUDE_CLI]: [{ value: "older", label: "Older" }],
        });
        await firstWriteEntered;
        const secondRefresh = sync.refreshCapabilitiesFile({
          [HARNESS_IDS.CLAUDE_CLI]: [{ value: "newer", label: "Newer" }],
        });
        await Promise.resolve();
        assert.strictEqual(writeCalls, 1);
        releaseFirstWrite();
        await Promise.all([firstRefresh, secondRefresh]);

        assert.strictEqual(writeCalls, 2);
        const capabilities = JSON.parse(
          await fs.readFile(capabilitiesPath, "utf8")
        ) as CapabilitiesFile;
        assert.deepStrictEqual(
          capabilities.harnesses.find(
            (harness) => harness.id === HARNESS_IDS.CLAUDE_CLI
          )?.models,
          [{ value: "newer", label: "Newer" }]
        );
        const siblingFiles = await fs.readdir(path.dirname(capabilitiesPath));
        assert.deepStrictEqual(
          siblingFiles.filter((file) => file.endsWith(".tmp")),
          []
        );
      } finally {
        releaseFirstWrite();
        syncInternals.writeCapabilities = originalWriteCapabilities;
      }
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // Regression: INIT is a per-client message, so its workflow half must describe
  // the receiving client. It used to read PANEL_CLIENT_ID unconditionally, and
  // `getInstanceForClient` falls back to the panel's instance for any client
  // with no binding of its own. Browser clients are unbound on every socket
  // close (`unregisterClient` clears their viewed id), so each reconnect READY
  // pushed the *panel's* workflow to the browser and the dashboard visibly
  // jumped off whatever the user was viewing — repeatedly, on a flaky link.
  // ────────────────────────────────────────────────────────────────────────────
  suite("sendInitialState workflow scoping", () => {
    /**
     * `views` maps a client to the workflow its bound instance holds.
     * `bound` is the separate viewer-registry answer, mirroring the real
     * orchestrator: the panel resolves to a lazily created instance even when
     * it is not registered, every other client resolves to nothing.
     */
    function makeViewOrchestrator(
      views: Record<string, string | undefined>,
      bound: string[] = Object.keys(views)
    ) {
      return {
        hasViewedWorkflow: (clientId: string) => bound.includes(clientId),
        getQueueState: (clientId: string) => ({
          workflowName: views[clientId],
          steps: views[clientId] ? [{ prompt: "step one" }] : [],
          status: "idle",
          currentIndex: 0,
          results: [],
        }),
        getCurrentPromptFile: (clientId: string) =>
          views[clientId]
            ? { fileName: `${views[clientId]}.json`, steps: [] }
            : null,
        getActivePromptQueue: () => null,
        getCompatibilityRegistry: () => undefined,
      } as any;
    }

    test("sends INIT without coordination scope when its snapshot times out", async () => {
      const messages: any[] = [];
      const postMessage = (message: any) => messages.push(message);
      const sync = new DashboardSettingsSync(
        postMessage,
        () =>
          ({
            ...makeViewOrchestrator({}),
            getCoordinationScopeSnapshot: async () => {
              throw new FileLockTimeoutError("board.jsonl.lock");
            },
          }) as any
      );

      await assert.doesNotReject(sync.sendInitialState(postMessage));

      const init = messages.find(
        (message) => message.type === MESSAGE_TYPES.INIT
      );
      assert.ok(init);
      assert.ok(!Object.hasOwn(init.data, "coordinationScope"));
    });

    test("INIT and settings updates carry the host terminal font family", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      let hostFont = "MesloLGM Nerd Font";
      const terminalFontFamily: TerminalFontFamilySource = {
        get: () => hostFont,
        onDidChange: () => ({ dispose: () => undefined }),
      };
      const sync = new DashboardSettingsSync(
        postMessage,
        () => makeViewOrchestrator({ [PANEL_CLIENT_ID]: "panel-workflow" }),
        undefined,
        undefined,
        undefined,
        {
          getWorkspaceRoot: () => undefined,
          getNamedRoots: () => [],
          terminalFontFamily,
        }
      );

      await sync.sendInitialState(postMessage);
      hostFont = "";
      sync.sendGlobalSettingsUpdate(postMessage);

      const init = messages.find((m) => m.type === MESSAGE_TYPES.INIT);
      const update = messages.find(
        (m) => m.type === MESSAGE_TYPES.GLOBAL_SETTINGS_UPDATED
      );
      assert.strictEqual(init.data.terminalFontFamily, "MesloLGM Nerd Font");
      assert.strictEqual(
        update.terminalFontFamily,
        "",
        "an empty value tells clients to fall back to the editor font"
      );
    });

    test("syncs preset settings and writes them to the selected scope", async () => {
      const messages: any[] = [];
      const preset = {
        usedAs: "any" as const,
        script: "npm test",
        onFail: "stopWorkflow" as const,
      };
      const stepPreset = { step: { prompt: "test" } };
      const originalSteps = ConfigurationUtils.getStepPresets;
      const originalLibrary = ConfigurationUtils.getConditionPresets;
      const originalNames = ConfigurationUtils.getDefaultConditions;
      const originalSet = configService.set;
      const writes: unknown[] = [];
      try {
        ConfigurationUtils.getStepPresets = () => ({ custom: stepPreset });
        ConfigurationUtils.getConditionPresets = () => ({ test: preset });
        ConfigurationUtils.getDefaultConditions = () => ["test"];
        configService.set = (async (key, value, scope) => {
          writes.push({ key, value, scope });
        }) as typeof configService.set;
        const sync = new DashboardSettingsSync(
          (message) => messages.push(message),
          () => makeViewOrchestrator({})
        );
        sync.sendGlobalSettingsUpdate((message) => messages.push(message));
        const update = messages.find(
          (message) => message.type === MESSAGE_TYPES.GLOBAL_SETTINGS_UPDATED
        );
        assert.deepStrictEqual(update.globalSettings.stepPresets, {
          custom: stepPreset,
        });
        assert.deepStrictEqual(update.globalSettings.conditionPresets, {
          test: preset,
        });
        assert.deepStrictEqual(update.globalSettings.defaultConditions, [
          "test",
        ]);
        sync.handleGlobalSettingsLoadRequest = async () => {};
        await sync.handleUpdateGlobalSetting(
          CONFIG_KEYS.CONDITION_PRESETS,
          { test: preset },
          "user",
          () => {}
        );
        await sync.handleUpdateGlobalSetting(
          CONFIG_KEYS.STEP_PRESETS,
          { custom: stepPreset },
          "workspace",
          () => {}
        );
        await sync.handleUpdateGlobalSetting(
          CONFIG_KEYS.DEFAULTS_CONDITIONS,
          ["test"],
          "workspace",
          () => {}
        );
        assert.deepStrictEqual(writes, [
          { key: "conditionPresets", value: { test: preset }, scope: "user" },
          {
            key: "stepPresets",
            value: { custom: stepPreset },
            scope: "workspace",
          },
          { key: "defaults.conditions", value: ["test"], scope: "workspace" },
        ]);
      } finally {
        ConfigurationUtils.getStepPresets = originalSteps;
        ConfigurationUtils.getConditionPresets = originalLibrary;
        ConfigurationUtils.getDefaultConditions = originalNames;
        configService.set = originalSet;
      }
    });

    test("sends an empty terminal font family when the host has no terminal font", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeViewOrchestrator({ [PANEL_CLIENT_ID]: "panel-workflow" })
      );

      await sync.sendInitialState(postMessage);

      const init = messages.find((m) => m.type === MESSAGE_TYPES.INIT);
      assert.strictEqual(init.data.terminalFontFamily, "");
    });

    test("sends the requesting client's own workflow, not the panel's", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeViewOrchestrator({
          [PANEL_CLIENT_ID]: "panel-workflow",
          "browser:1": "browser-workflow",
        })
      );

      await sync.sendInitialState(postMessage, "browser:1");

      const init = messages.find((m) => m.type === MESSAGE_TYPES.INIT);
      assert.strictEqual(
        init.data.workflowName,
        "browser-workflow",
        "INIT must describe the client it is sent to"
      );
      assert.strictEqual(init.data.fileName, "browser-workflow.json");
    });

    test("sends an empty workflow to a client with no view of its own", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeViewOrchestrator({ [PANEL_CLIENT_ID]: "panel-workflow" })
      );

      // A browser client that just reconnected: registered, but not yet bound
      // to a workflow. handleClientReady replays its real view moments later.
      await sync.sendInitialState(postMessage, "browser:1");

      const init = messages.find((m) => m.type === MESSAGE_TYPES.INIT);
      assert.deepStrictEqual(
        init.data.steps,
        [],
        "an empty steps array is what makes the webview's INIT handler leave the client's current view untouched"
      );
      assert.strictEqual(init.data.workflowName, "");
      assert.strictEqual(init.data.fileName, "");
    });

    test("advertises no optional actions for a host without optional methods", async () => {
      const messages: any[] = [];
      const sync = new DashboardSettingsSync(
        (message) => messages.push(message),
        () => makeViewOrchestrator({}),
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(process.cwd(), undefined, {})
      );

      await sync.sendInitialState();

      const init = messages.find(
        (message) => message.type === MESSAGE_TYPES.INIT
      );
      assert.deepStrictEqual(init.data.hostCapabilities, []);
    });

    test("advertises the methods implemented by the VS Code host", async () => {
      const messages: any[] = [];
      const sync = new DashboardSettingsSync(
        (message) => messages.push(message),
        () => makeViewOrchestrator({}),
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(
          process.cwd(),
          undefined,
          new VsCodeDashboardHostActions()
        )
      );

      await sync.sendInitialState();

      const init = messages.find(
        (message) => message.type === MESSAGE_TYPES.INIT
      );
      assert.deepStrictEqual(
        init.data.hostCapabilities,
        Object.values(DASHBOARD_HOST_CAPABILITIES)
      );
    });

    test("withholds host-screen actions from a hosted browser client of the VS Code host", async () => {
      const messages: any[] = [];
      const postMessage = (message: any) => messages.push(message);
      const sync = new DashboardSettingsSync(
        postMessage,
        () => makeViewOrchestrator({}),
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(
          process.cwd(),
          undefined,
          new VsCodeDashboardHostActions()
        )
      );

      // A phone connected through the hosted server can't see a native file
      // dialog or VS Code window opened on the host, so it must fall back to
      // the dashboard's web-native pickers and views.
      await sync.sendInitialState(postMessage, "browser:1");

      const init = messages.find(
        (message) => message.type === MESSAGE_TYPES.INIT
      );
      assert.deepStrictEqual(init.data.hostCapabilities, [
        DASHBOARD_HOST_CAPABILITIES.openContentPreview,
      ]);
    });

    test("still describes the panel's lazily created instance for an unbound panel", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      // Nothing is bound in the viewer registry — the state the panel gets here
      // comes from the instance `getActiveInstance()` creates on demand, which
      // is the one client legitimately entitled to that fallback.
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeViewOrchestrator({ [PANEL_CLIENT_ID]: "panel-workflow" }, [])
      );

      await sync.sendInitialState(postMessage);

      const init = messages.find((m) => m.type === MESSAGE_TYPES.INIT);
      assert.strictEqual(init.data.workflowName, "panel-workflow");
    });
  });

  suite("buildGlobalSettings step preset library", () => {
    test("carries each scope's library, with the workspace map empty while untrusted", () => {
      const original = configService.getScoped;
      let workspaceTrusted = false;
      configService.getScoped = ((key, scope) => {
        if (key === "stepPresets") {
          if (scope === SETTING_SCOPES.WORKSPACE) {
            // `getScoped` is where an untrusted workspace's sensitive values
            // are withheld, so the payload only ever sees this answer.
            return workspaceTrusted
              ? { w: { step: { prompt: "workspace" } } }
              : undefined;
          }
          return { u: { step: { prompt: "user" } } };
        }
        return original.call(configService, key, scope);
      }) as typeof configService.getScoped;
      try {
        const sync = new DashboardSettingsSync(
          () => undefined,
          () => undefined
        );
        assert.deepStrictEqual(sync.buildGlobalSettings().stepPresetLibrary, {
          user: { u: { step: { prompt: "user" } } },
          workspace: {},
        });
        workspaceTrusted = true;
        assert.deepStrictEqual(sync.buildGlobalSettings().stepPresetLibrary, {
          user: { u: { step: { prompt: "user" } } },
          workspace: { w: { step: { prompt: "workspace" } } },
        });
      } finally {
        configService.getScoped = original;
      }
    });
  });

  suite("handleGlobalSettingsLoadRequest", () => {
    test("includes withheld workspace setting names and states", async () => {
      const original = configService.getWithheldWorkspaceSettings;
      configService.getWithheldWorkspaceSettings = (() => [
        {
          settingPath: "conditionPresets",
          state: "pending",
          entryNames: ["deploy"],
        },
      ]) as typeof configService.getWithheldWorkspaceSettings;
      try {
        const messages: any[] = [];
        const sync = new DashboardSettingsSync(
          (message) => messages.push(message),
          () => undefined
        );
        await sync.handleGlobalSettingsLoadRequest((message) =>
          messages.push(message)
        );
        const loaded = messages.find(
          (message) => message.type === MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED
        );
        assert.deepStrictEqual(loaded.withheldWorkspaceSettings, [
          {
            settingPath: "conditionPresets",
            state: "pending",
            entryNames: ["deploy"],
          },
        ]);
      } finally {
        configService.getWithheldWorkspaceSettings = original;
      }
    });

    test("includes condition libraries and defaults by scope", async () => {
      const original = configService.getScoped;
      configService.getScoped = ((key, scope) => {
        if (key === "stepPresets")
          return { [scope]: { step: { prompt: scope } } };
        if (key === "conditionPresets")
          return {
            [scope]: { usedAs: "any", script: scope, onFail: "stopWorkflow" },
          };
        if (key === "defaults")
          return { conditions: [scope], stepPresets: [scope] };
        return original.call(configService, key, scope);
      }) as typeof configService.getScoped;
      try {
        const messages: any[] = [];
        const sync = new DashboardSettingsSync(
          (message) => messages.push(message),
          () => undefined
        );
        await sync.handleGlobalSettingsLoadRequest((message) =>
          messages.push(message)
        );
        const loaded = messages.find(
          (message) => message.type === MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED
        );
        assert.deepStrictEqual(
          Object.keys(loaded.settings.conditionPresetsByScope.user),
          ["user"]
        );
        assert.deepStrictEqual(
          Object.keys(loaded.settings.conditionPresetsByScope.workspace),
          ["workspace"]
        );
        assert.deepStrictEqual(loaded.settings.stepPresetsByScope, {
          user: { user: { step: { prompt: "user" } } },
          workspace: { workspace: { step: { prompt: "workspace" } } },
        });
        assert.deepStrictEqual(loaded.settings.defaultStepPresetsByScope, {
          user: ["user"],
          workspace: ["workspace"],
        });
        assert.deepStrictEqual(loaded.settings.defaultConditionsByScope, {
          user: ["user"],
          workspace: ["workspace"],
        });
      } finally {
        configService.getScoped = original;
      }
    });

    test("includes user and workspace template variable defaults separately", async () => {
      const originalGetScoped = configService.getScoped;
      configService.getScoped = ((key, scope) => {
        if (key !== "templates") {
          return originalGetScoped.call(configService, key, scope);
        }
        return {
          variableDefaults:
            scope === "user"
              ? { sample: { topic: "user value" } }
              : { sample: { topic: "workspace value" } },
        };
      }) as typeof configService.getScoped;
      try {
        const messages: any[] = [];
        const sync = new DashboardSettingsSync(
          (message) => messages.push(message),
          () => undefined
        );
        await sync.handleGlobalSettingsLoadRequest((message) =>
          messages.push(message)
        );
        const loaded = messages.find(
          (message) => message.type === MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED
        );
        assert.deepStrictEqual(
          loaded.settings.templateVariableDefaultsByScope,
          {
            user: { sample: { topic: "user value" } },
            workspace: { sample: { topic: "workspace value" } },
          }
        );
      } finally {
        configService.getScoped = originalGetScoped;
      }
    });

    test("includes each layer's own raw settings as settingsByScope", async () => {
      const originalGetLayer = configService.getLayer;
      configService.getLayer = ((scope) =>
        scope === "user"
          ? { defaults: { harness: "claude-cli" } }
          : {
              defaults: { harness: "codex-cli" },
            }) as typeof configService.getLayer;
      try {
        const messages: any[] = [];
        const postMessage = (msg: any) => messages.push(msg);
        const sync = new DashboardSettingsSync(postMessage, () => undefined);
        await sync.handleGlobalSettingsLoadRequest(postMessage);

        const settingsMsg = messages.find(
          (m) => m.type === MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED
        );
        assert.ok(settingsMsg, "GLOBAL_SETTINGS_LOADED should be sent");
        assert.deepStrictEqual(settingsMsg.settings.settingsByScope, {
          user: { defaults: { harness: "claude-cli" } },
          workspace: { defaults: { harness: "codex-cli" } },
        });
      } finally {
        configService.getLayer = originalGetLayer;
      }
    });

    test("includes active CLI overlay leaf paths in the settings payload", async () => {
      configService.setCliOverlay(
        {
          diagnostics: { verboseLogging: true },
          server: {
            port: 9000,
            bindAddress: "0.0.0.0",
            tls: { enabled: true },
            fallbackPorts: [9001, 9002],
            theme: "dark",
          },
        },
        ["server.theme"]
      );
      try {
        const messages: any[] = [];
        const sync = new DashboardSettingsSync(
          (message) => messages.push(message),
          () => undefined
        );
        await sync.handleGlobalSettingsLoadRequest((message) =>
          messages.push(message)
        );
        const loaded = messages.find(
          (message) => message.type === MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED
        );
        assert.deepStrictEqual(loaded.settings.cliOverlayPaths.sort(), [
          "diagnostics.verboseLogging",
          "server.bindAddress",
          "server.fallbackPorts",
          "server.port",
          "server.theme",
          "server.tls.enabled",
        ]);
      } finally {
        configService.setCliOverlay({});
      }
    });

    test("should include notifications settings and leaf-level source metadata", async () => {
      const originalGetAll = configService.getAll.bind(configService);
      const originalGetLeafSources =
        configService.getLeafSources.bind(configService);

      try {
        configService.getAll = (() => ({
          ...CTRLYOKE_SETTINGS_DEFAULTS,
          defaults: {
            ...CTRLYOKE_SETTINGS_DEFAULTS.defaults,
            toolPermissions: null,
          },
          notifications: {
            ...CTRLYOKE_SETTINGS_DEFAULTS.notifications,
            browser: {
              ...CTRLYOKE_SETTINGS_DEFAULTS.notifications.browser,
              mode: "push",
            },
          },
        })) as typeof configService.getAll;

        configService.getLeafSources = (() => ({
          "notifications.browser.mode": "workspace",
        })) as typeof configService.getLeafSources;

        const messages: any[] = [];
        const postMessage = (msg: any) => messages.push(msg);
        const sync = new DashboardSettingsSync(postMessage, () => undefined);

        await sync.handleGlobalSettingsLoadRequest(postMessage);

        const settingsMsg = messages.find(
          (m) => m.type === MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED
        );
        assert.ok(settingsMsg, "GLOBAL_SETTINGS_LOADED should be sent");
        assert.strictEqual(
          settingsMsg.settings.settings.notifications.browser.mode,
          "push"
        );
        assert.strictEqual(
          settingsMsg.settings.settings.defaults.toolPermissions,
          null
        );
        assert.strictEqual(
          settingsMsg.settings.sources["notifications.browser.mode"],
          "workspace"
        );
      } finally {
        configService.getAll = originalGetAll;
        configService.getLeafSources = originalGetLeafSources;
      }
    });
  });

  suite("discoverAgents", () => {
    test("should expose bundled agents when no workspace is open", async () => {
      const restoreWorkspaceFolders = snapshotProperty(
        vscode.workspace,
        "workspaceFolders"
      );
      const messages: any[] = [];

      try {
        Object.defineProperty(vscode.workspace, "workspaceFolders", {
          value: undefined,
          configurable: true,
        });
        const sync = new DashboardSettingsSync(
          (message) => messages.push(message),
          () => undefined
        );

        await sync.discoverAgents();

        const update = messages.find(
          (message) => message.type === MESSAGE_TYPES.AGENTS_UPDATE
        );
        assert.ok(update, "agent discovery should notify the dashboard");
        assert.ok(
          update.data.availableAgents.some(
            (agent: { name: string }) =>
              agent.name === "ctrlyoke-workflow-composer"
          ),
          "the bundled workflow composer should be available without a workspace"
        );
      } finally {
        restoreWorkspaceFolders();
      }
    });
  });

  suite("handleGenerateServerCert", () => {
    function hideGlobalNavigator(): void {
      Object.defineProperty(globalThis, "navigator", {
        value: undefined,
        configurable: true,
        writable: true,
      });
    }

    test("should save generated certs to the user ctrlyoke folder when scope is user", async function () {
      const originalGet = configService.get.bind(configService);
      const originalSet = configService.set.bind(configService);

      const homeDir = tempDir("user-home");
      const setCalls: Array<{ key: string; value: unknown; scope: string }> =
        [];

      try {
        configService.get = ((key: string) =>
          key === CONFIG_KEYS.SERVER
            ? { bindAddress: "127.0.0.1" }
            : undefined) as typeof configService.get;
        configService.set = (async (key, value, scope) => {
          setCalls.push({ key, value, scope });
        }) as typeof configService.set;

        const messages: any[] = [];
        const postMessage = (msg: any) => messages.push(msg);
        const sync = new DashboardSettingsSync(
          postMessage,
          () => undefined,
          undefined,
          undefined,
          // Generating a certificate needs no license.
          async () => ({
            isPro: false,
            hasRemoteAccess: false,
            trialEndsAt: null,
          })
        );

        hideGlobalNavigator();
        await sync.handleGenerateServerCert(postMessage, "user", () => homeDir);

        const expectedCertPath = path.join(
          homeDir,
          ".ctrlyoke",
          "certs",
          "cert.pem"
        );
        const expectedKeyPath = path.join(
          homeDir,
          ".ctrlyoke",
          "certs",
          "key.pem"
        );

        await fs.access(expectedCertPath);
        await fs.access(expectedKeyPath);

        const certPem = await fs.readFile(expectedCertPath, "utf8");
        const keyPem = await fs.readFile(expectedKeyPath, "utf8");
        const cert = new X509Certificate(certPem);

        assert.match(
          keyPem,
          /^-----BEGIN PRIVATE KEY-----/m,
          "generated key should remain a Node-compatible PKCS#8 private key"
        );
        assert.strictEqual(
          cert.ca,
          true,
          "generated certificate must remain a CA certificate for the mobile trust flow"
        );
        assert.match(
          cert.subject,
          /CN=ctrlyoke Local CA/,
          "generated certificate should preserve the expected common name"
        );
        assert.match(
          cert.subjectAltName ?? "",
          /DNS:localhost/,
          "generated certificate should include localhost as a DNS SAN"
        );
        assert.match(
          cert.subjectAltName ?? "",
          /IP Address:127\.0\.0\.1/,
          "generated certificate should include loopback as an IP SAN"
        );

        assert.deepStrictEqual(
          setCalls,
          [
            {
              key: CONFIG_KEYS.SERVER_TLS_CERT_PATH,
              value: expectedCertPath,
              scope: "user",
            },
            {
              key: CONFIG_KEYS.SERVER_TLS_KEY_PATH,
              value: expectedKeyPath,
              scope: "user",
            },
          ],
          "user-scoped cert generation should save paths under ~/.ctrlyoke/certs and persist them to user settings"
        );
      } finally {
        configService.get = originalGet;
        configService.set = originalSet;
      }
    });

    test("should save generated certs to the workspace ctrlyoke folder when scope is workspace", async function () {
      // Real RSA-2048 keygen is synchronous and slow — see the user-scope test above.

      const originalGet = configService.get.bind(configService);
      const originalSet = configService.set.bind(configService);
      const workspaceRoot = tempDir("workspace-root");
      const setCalls: Array<{ key: string; value: unknown; scope: string }> =
        [];

      try {
        configService.get = ((key: string) =>
          key === CONFIG_KEYS.SERVER
            ? { bindAddress: "127.0.0.1" }
            : undefined) as typeof configService.get;
        configService.set = (async (key, value, scope) => {
          setCalls.push({ key, value, scope });
        }) as typeof configService.set;

        const messages: any[] = [];
        const postMessage = (msg: any) => messages.push(msg);
        const sync = new DashboardSettingsSync(
          postMessage,
          () => undefined,
          undefined,
          undefined,
          async () => ({
            isPro: true,
            hasRemoteAccess: true,
            trialEndsAt: null,
          }),
          nodeSettingsHost(workspaceRoot)
        );

        hideGlobalNavigator();
        await sync.handleGenerateServerCert(postMessage, "workspace");

        const expectedCertPath = path.join(
          workspaceRoot,
          ".ctrlyoke",
          "certs",
          "cert.pem"
        );
        const expectedKeyPath = path.join(
          workspaceRoot,
          ".ctrlyoke",
          "certs",
          "key.pem"
        );

        await fs.access(expectedCertPath);
        await fs.access(expectedKeyPath);
        assert.deepStrictEqual(
          setCalls,
          [
            {
              key: CONFIG_KEYS.SERVER_TLS_CERT_PATH,
              value: expectedCertPath,
              scope: "workspace",
            },
            {
              key: CONFIG_KEYS.SERVER_TLS_KEY_PATH,
              value: expectedKeyPath,
              scope: "workspace",
            },
          ],
          "workspace-scoped cert generation should save paths under the workspace .ctrlyoke/certs directory and persist them to workspace settings"
        );
      } finally {
        configService.get = originalGet;
        configService.set = originalSet;
      }
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  suite("sendWorkflowPropertiesToSettings", () => {
    /**
     * Regression: switching to an existing workflow must populate
     * WorkflowPropertiesPanel with all workflow-level properties from the
     * working file.  applyWorkflowChange() no longer clears workflowProperties
     * eagerly (that caused a flash of global defaults) — WORKFLOW_PROPERTIES_UPDATE
     * does a full atomic replacement instead.  This test verifies all 13
     * workflow-level fields survive the round-trip through sendWorkflowPropertiesToSettings.
     */
    test("should load all workflow properties from working file when switching to an existing workflow", async () => {
      const workingFile = {
        workflowName: "existing-workflow",
        startedAt: Date.now(),
        lastModifiedAt: Date.now(),
        harness: "claude-cli",
        model: "claude-opus-4",
        agent: "my-agent.md",
        skills: ["skill-one", "skill-two"],
        resumeSession: true,
        sessionId: "abc-123",
        mcpServers: ["ctrlyoke"],
        hooks: [{ type: "postToolUse", command: "echo done" }],
        errorBehavior: { onError: "retry", maxRetries: 3, retryDelaySec: 2 },
        endCondition: {
          script: "npm test",
          expected: "true",
          maxRetries: 3,
          timeoutSec: 0.06,
          retryPrompt: "Fix the failing tests",
        },
        preCondition: { script: "check.sh", expected: "ok" },
        priorContext: "last",
        additionalArgs: "--verbose",
        toolPermissions: {
          mode: "custom",
          allowedTools: ["write"],
          deniedTools: ["shell(rm:*)"],
        },
        steps: [{ prompt: "do the thing" }],
        _runtime: { currentIndex: 0, executionState: "idle" },
      };

      const filePath = tempFile("existing-workflow");
      await fs.writeFile(filePath, JSON.stringify(workingFile), "utf-8");

      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeOrchestrator(filePath)
      );

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const propsMsg = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      );
      assert.ok(
        propsMsg,
        "WORKFLOW_PROPERTIES_UPDATE message should be sent on workflow switch"
      );

      const props = propsMsg.workflowProperties;
      assert.strictEqual(
        props.harness,
        "claude-cli",
        "harness should be loaded from working file"
      );
      assert.strictEqual(
        props.model,
        "claude-opus-4",
        "model should be loaded from working file"
      );
      assert.strictEqual(
        props.agent,
        "my-agent.md",
        "agent should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.skills,
        ["skill-one", "skill-two"],
        "skills should be loaded from working file"
      );
      assert.strictEqual(
        props.resumeSession,
        true,
        "resumeSession should be loaded from working file"
      );
      assert.strictEqual(
        props.sessionId,
        "abc-123",
        "sessionId should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.mcpServers,
        ["ctrlyoke"],
        "mcpServers should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.hooks,
        [{ type: "postToolUse", command: "echo done" }],
        "hooks should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.errorBehavior,
        { onError: "retry", maxRetries: 3, retryDelaySec: 2 },
        "errorBehavior should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.endCondition,
        workingFile.endCondition,
        "endCondition should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.preCondition,
        workingFile.preCondition,
        "preCondition should be loaded from working file"
      );
      assert.strictEqual(
        props.priorContext,
        "last",
        "priorContext should be loaded from working file"
      );
      assert.strictEqual(
        props.additionalArgs,
        "--verbose",
        "additionalArgs should be loaded from working file"
      );
      assert.deepStrictEqual(
        props.toolPermissions,
        workingFile.toolPermissions,
        "toolPermissions should be loaded from working file"
      );

      const loadedMsg = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_LOADED
      );
      assert.ok(
        loadedMsg,
        "WORKFLOW_LOADED message should be sent after properties"
      );
    });

    test("should carry the working file's conditions in the properties payload", async () => {
      const conditions = {
        committed: { usedAs: "endCondition", script: "git status --porcelain" },
      };
      const filePath = tempFile("with-conditions");
      await fs.writeFile(
        filePath,
        JSON.stringify({
          workflowName: "with-conditions",
          conditions,
          worktreePresets: { lane: { mode: "managed", setup: "npm ci" } },
          steps: [{ prompt: "step one" }],
        }),
        "utf-8"
      );

      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeOrchestrator(filePath)
      );
      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const propsMsg = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      );
      assert.deepStrictEqual(
        propsMsg.workflowProperties.conditions,
        conditions
      );
      assert.deepStrictEqual(propsMsg.workflowProperties.worktreePresets, {
        lane: { mode: "managed", setup: "npm ci" },
      });
    });

    test("an inline projection's payload carries the inline workflow's own conditions", async () => {
      const inlineConditions = { inlineGate: { script: "exit 0" } };
      const orchestrator = makeOrchestrator(undefined);
      orchestrator.viewsInlineProjection = () => true;
      orchestrator.getViewDefinition = async () => ({
        definition: {
          conditions: inlineConditions,
          worktreePresets: { inner: { mode: "managed" } },
          steps: [{ prompt: "inner" }],
        },
      });

      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () => orchestrator);
      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const propsMsg = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      );
      assert.deepStrictEqual(
        propsMsg.workflowProperties.conditions,
        inlineConditions
      );
      assert.deepStrictEqual(propsMsg.workflowProperties.worktreePresets, {
        inner: { mode: "managed" },
      });
    });

    test("should send WORKFLOW_PROPERTIES_UPDATE with undefined optional fields for a minimal working file", async () => {
      const workingFile = {
        workflowName: "minimal-workflow",
        startedAt: Date.now(),
        lastModifiedAt: Date.now(),
        steps: [{ prompt: "step one" }],
        _runtime: { currentIndex: 0, executionState: "idle" },
      };

      const filePath = tempFile("minimal");
      await fs.writeFile(filePath, JSON.stringify(workingFile), "utf-8");

      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeOrchestrator(filePath)
      );

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const propsMsg = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      );
      assert.ok(
        propsMsg,
        "WORKFLOW_PROPERTIES_UPDATE should be sent even for a minimal working file"
      );

      const props = propsMsg.workflowProperties;
      assert.strictEqual(
        props.harness,
        undefined,
        "harness should be undefined when not set in working file"
      );
      assert.strictEqual(
        props.model,
        undefined,
        "model should be undefined when not set in working file"
      );
      assert.strictEqual(
        props.endCondition,
        undefined,
        "endCondition should be undefined when not set in working file"
      );
      assert.strictEqual(
        props.errorBehavior,
        undefined,
        "errorBehavior should be undefined when not set in working file"
      );
    });

    /**
     * Regression: `loadRunViewForClient` moves a client's view address without
     * rebinding its executor, so the bound instance still points at the workflow
     * the user just left. Reading the instance's file here republished the
     * previous workflow's properties over the ones the panel had just received.
     */
    test("should read the client's viewed definition, not its bound instance's working file", async () => {
      const viewedPath = tempFile("viewed");
      const instancePath = tempFile("bound-instance");
      await fs.writeFile(
        viewedPath,
        JSON.stringify({ harness: "codex-cli", model: "gpt-6-sol" }),
        "utf-8"
      );
      await fs.writeFile(
        instancePath,
        JSON.stringify({ harness: "claude-cli", model: "claude-opus-4" }),
        "utf-8"
      );

      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeOrchestrator(instancePath, viewedPath)
      );

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const props = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      )?.workflowProperties;
      assert.strictEqual(props.harness, "codex-cli");
      assert.strictEqual(props.model, "gpt-6-sol");
    });

    test("should fall back to the bound instance when the addressed file is gone", async () => {
      const instancePath = tempFile("fallback-instance");
      await fs.writeFile(
        instancePath,
        JSON.stringify({ harness: "claude-cli" }),
        "utf-8"
      );

      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      // A promoted draft's file is deleted; the address can name it briefly.
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeOrchestrator(instancePath, tempFile("deleted-draft"))
      );

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const props = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      )?.workflowProperties;
      assert.strictEqual(props.harness, "claude-cli");
    });

    test("should send no messages when orchestrator has no working file path", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () =>
        makeOrchestrator(undefined)
      );

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      assert.strictEqual(
        messages.length,
        0,
        "No messages should be sent when working file path is missing"
      );
    });

    test("pushes the projection's own properties, never the parent's, to a client viewing an inline projection", async () => {
      const instancePath = tempFile("inline-parent");
      await fs.writeFile(
        instancePath,
        JSON.stringify({ harness: "claude-cli", model: "parent-model" }),
        "utf-8"
      );
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const orchestrator = makeOrchestrator(instancePath, instancePath);
      orchestrator.getViewAddress = () => ({
        workflowKey: "parent",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base: { workflowKey: "parent", kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        inlinePath: ["step-1"],
      });
      orchestrator.getViewFilePath = () => {
        throw new Error("a projection must not read a file");
      };
      orchestrator.getQueueState = () => {
        throw new Error("a projection must not read the bound queue");
      };
      const inheritedLayer = {
        model: { value: "parent-model", fromDepth: 0 },
      };
      orchestrator.getViewDefinition = async () => ({
        definition: { steps: [{ prompt: "x" }], harness: "codex-cli" },
        definitionRevision: 1,
        inheritedLayer,
      });
      const sync = new DashboardSettingsSync(postMessage, () => orchestrator);

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      const update = messages.find(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      );
      const props = update?.workflowProperties;
      assert.strictEqual(props.harness, "codex-cli");
      // The projection wrote no model, so none is shown (not the parent's)...
      assert.strictEqual(props.model, undefined);
      // ...the parent's rides beside it as the inherited middle layer.
      assert.deepStrictEqual(update.inheritedLayer, inheritedLayer);
      assert.ok(messages.some((m) => m.type === MESSAGE_TYPES.WORKFLOW_LOADED));
    });

    test("frames under an unaddressed workflow never fall back to the bound instance's file", async () => {
      const instancePath = tempFile("inline-unaddressed-parent");
      await fs.writeFile(
        instancePath,
        JSON.stringify({ harness: "claude-cli" }),
        "utf-8"
      );
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const orchestrator = makeOrchestrator(instancePath, instancePath);
      orchestrator.viewsInlineProjection = () => true;
      orchestrator.getViewDefinition = async () => null;
      const sync = new DashboardSettingsSync(postMessage, () => orchestrator);

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      assert.deepStrictEqual(messages, [
        {
          type: MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE,
          workflowProperties: {},
        },
      ]);
    });

    test("an inline projection's property write never seeds a working file on the parent's instance", async () => {
      const calls: string[] = [];
      const orchestrator = makeOrchestrator(undefined);
      orchestrator.ensureEphemeralWorkingFile = async () => {
        calls.push("ensure");
      };
      orchestrator.updateWorkingFileProperties = async () => {
        calls.push("update");
        return null;
      };
      const sync = new DashboardSettingsSync(
        () => {},
        () => orchestrator
      );
      const base = {
        workflowKey: "parent",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      } as const;

      const created = await sync.handleUpdateWorkflowProperties(
        {
          address: {
            workflowKey: "parent" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
            base: base as never,
            inlinePath: ["step-1"],
          },
          expectedDefinitionRevision: 2,
          expectedDescriptorRevision: 1,
        },
        { model: "inline-model" },
        () => {},
        "panel"
      );

      assert.strictEqual(created, false);
      assert.deepStrictEqual(calls, ["update"]);
    });

    test("an unaddressed inline property write does not seed the parent", async () => {
      const calls: string[] = [];
      const orchestrator = makeOrchestrator(undefined);
      orchestrator.viewsInlineProjection = () => true;
      orchestrator.ensureEphemeralWorkingFile = async () => {
        calls.push("seed");
      };
      orchestrator.updateWorkingFileProperties = async (
        _mutation: unknown,
        properties: unknown
      ) => {
        calls.push(JSON.stringify(properties));
      };
      const sync = new DashboardSettingsSync(
        () => {},
        () => orchestrator
      );
      await sync.handleUpdateWorkflowProperties(
        undefined,
        { model: "inline-model" },
        () => {},
        "panel"
      );
      assert.deepStrictEqual(calls, ['{"model":"inline-model"}']);
    });

    test("should send no messages when orchestrator is unavailable", async () => {
      const messages: any[] = [];
      const postMessage = (msg: any) => messages.push(msg);
      const sync = new DashboardSettingsSync(postMessage, () => undefined);

      await sync.sendWorkflowPropertiesToSettings(postMessage, "panel");

      assert.strictEqual(
        messages.length,
        0,
        "No messages should be sent when orchestrator is undefined"
      );
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // Regression: LOAD_WORKFLOW must repopulate WorkflowPropertiesPanel
  //
  // RUN_VIEW_LOADED (emitted by loadRunViewForClient) triggers applyWorkflowChange()
  // in the webview which calls clearWorkflowProperties().  Without a follow-up
  // sendWorkflowPropertiesToSettings() call the properties panel stays blank after
  // switching to an existing workflow via the recent workflows dropdown.
  // ────────────────────────────────────────────────────────────────────────────
  suite("DashboardMessageRouter — LOAD_WORKFLOW handler", () => {
    test("should call sendWorkflowPropertiesToSettings after loading an existing workflow", async () => {
      let sendPropsCalled = false;

      const mockSettingsSync = {
        sendWorkflowPropertiesToSettings: async (
          _postMessage: any,
          _clientId: string
        ) => {
          sendPropsCalled = true;
        },
      } as any;

      const mockOrchestrator = {
        loadRunViewForClient: async () => {
          /* no-op */
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => mockOrchestrator,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({
        type: MESSAGE_TYPES.LOAD_WORKFLOW,
        address: {
          workflowKey: "my-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-01-01T00-00-00-000Z" as never,
        },
      });

      assert.ok(
        sendPropsCalled,
        "sendWorkflowPropertiesToSettings must be called after LOAD_WORKFLOW so WorkflowPropertiesPanel is populated with the loaded workflow's saved properties"
      );
    });

    // Regression: LOAD_WORKFLOW also arrives carrying a source `filePath` — the
    // standalone "Load from File" picker and the workspace-editor context menu
    // both send that shape. An address-only handler dropped them on the floor,
    // so loading a workflow from file did nothing at all (and logged nothing).
    test("should load a source file when the message carries filePath instead of address", async () => {
      const loadedPaths: string[] = [];
      let sendPropsCalled = false;

      const mockSettingsSync = {
        sendWorkflowPropertiesToSettings: async () => {
          sendPropsCalled = true;
        },
      } as any;

      const mockOrchestrator = {
        loadRunViewForClient: async () => {
          assert.fail(
            "a filePath-only LOAD_WORKFLOW must not be routed as a run address"
          );
        },
        loadPromptFileForClient: async (filePath: string) => {
          loadedPaths.push(filePath);
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => mockOrchestrator,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({
        type: MESSAGE_TYPES.LOAD_WORKFLOW,
        filePath: "flows/example.ctrlyoke.yaml",
      });

      assert.strictEqual(
        loadedPaths.length,
        1,
        "LOAD_WORKFLOW with a filePath must load that source file for the requesting client"
      );
      assert.ok(
        loadedPaths[0]
          .replace(/\\/g, "/")
          .endsWith("flows/example.ctrlyoke.yaml"),
        `expected the requested file to be loaded, got "${loadedPaths[0]}"`
      );
      assert.ok(
        sendPropsCalled,
        "the loaded file's properties must be synced to the PropertiesPanel"
      );
    });

    test("should NOT call sendWorkflowPropertiesToSettings when orchestrator is unavailable (falls back to serializer)", async () => {
      let sendPropsCalled = false;

      const mockSettingsSync = {
        sendWorkflowPropertiesToSettings: async () => {
          sendPropsCalled = true;
        },
      } as any;

      const mockSerializer = {
        handleLoadWorkflow: (_message: any) => {
          /* no-op */
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        mockSerializer,
        () => undefined, // no orchestrator
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({
        type: MESSAGE_TYPES.LOAD_WORKFLOW,
        address: {
          workflowKey: "my-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-01-01T00-00-00-000Z" as never,
        },
      });

      assert.strictEqual(
        sendPropsCalled,
        false,
        "sendWorkflowPropertiesToSettings should not be called when falling back to the serializer (no orchestrator)"
      );
    });
  });

  suite("DashboardMessageRouter — READY handler", () => {
    test("tells sendInitialState which client the INIT is for", async () => {
      const initClientIds: string[] = [];

      const mockSettingsSync = {
        sendInitialState: async (_postMessage: any, clientId: string) => {
          initClientIds.push(clientId);
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route(
        { type: MESSAGE_TYPES.READY },
        { postMessage: () => {}, clientTag: "browser:1" }
      );
      await router.route({ type: MESSAGE_TYPES.READY });

      assert.deepStrictEqual(
        initClientIds,
        ["browser:1", PANEL_CLIENT_ID],
        "INIT's workflow payload is client-scoped, so READY must forward the sending client's id"
      );
    });

    test("ignores duplicate panel READY messages for the same webview", async () => {
      let panelReady = false;
      let initialStateSendCount = 0;

      const mockSettingsSync = {
        sendInitialState: async () => {
          initialStateSendCount++;
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => undefined,
        {} as any,
        {
          handleClearWorkflow: async () => {},
          updateWorkflowName: () => {},
          onPanelReady: () => {
            if (panelReady) return false;
            panelReady = true;
            return true;
          },
        }
      );

      await router.route({ type: MESSAGE_TYPES.READY });
      await router.route({ type: MESSAGE_TYPES.READY });

      assert.strictEqual(
        initialStateSendCount,
        1,
        "duplicate READY must not restart initial state and workflow replay"
      );
    });

    test("treats READY with a different pageLoadId as a fresh page, not a duplicate", async () => {
      // Mirrors CtrlYokeWebviewProvider.handlePanelReady(): dedupe only within
      // the same page load (BootstrapApp's early READY vs. App.tsx's later
      // one), never across a window.location.reload() of the retained
      // WebviewView, which starts a new page load with a new pageLoadId.
      let panelReady = false;
      let readyPageLoadId: string | undefined;
      let initialStateSendCount = 0;

      const mockSettingsSync = {
        sendInitialState: async () => {
          initialStateSendCount++;
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => undefined,
        {} as any,
        {
          handleClearWorkflow: async () => {},
          updateWorkflowName: () => {},
          onPanelReady: (pageLoadId?: string) => {
            if (
              panelReady &&
              pageLoadId !== undefined &&
              pageLoadId === readyPageLoadId
            ) {
              return false;
            }
            panelReady = true;
            readyPageLoadId = pageLoadId;
            return true;
          },
        }
      );

      // BootstrapApp + App.tsx both sending READY for the same page load.
      await router.route({ type: MESSAGE_TYPES.READY, pageLoadId: "page-1" });
      await router.route({ type: MESSAGE_TYPES.READY, pageLoadId: "page-1" });
      // The webview reloads (e.g. a watchdog firing): a new page load sends
      // its own READY with a different pageLoadId.
      await router.route({ type: MESSAGE_TYPES.READY, pageLoadId: "page-2" });

      assert.strictEqual(
        initialStateSendCount,
        2,
        "a READY from a reloaded page must still complete the handshake, even though the retained WebviewView already handled an earlier page's READY"
      );
    });
  });

  suite("DashboardMessageRouter — CREATE_WORKFLOW handler", () => {
    test("should sync seeded properties after creating a workflow from a template", async () => {
      let sendPropsCalled = false;

      const mockSettingsSync = {
        sendWorkflowPropertiesToSettings: async (
          _postMessage: any,
          _clientId: string
        ) => {
          sendPropsCalled = true;
        },
      } as any;

      const mockSerializer = {
        handleCreateWorkflow: async () => true,
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        mockSerializer,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({ type: MESSAGE_TYPES.CREATE_WORKFLOW });

      assert.ok(
        sendPropsCalled,
        "sendWorkflowPropertiesToSettings must be called after CREATE_WORKFLOW so WorkflowPropertiesPanel receives the new workflow's seeded defaults"
      );
    });

    test("should not sync properties when workflow creation fails", async () => {
      let sendPropsCalled = false;

      const mockSettingsSync = {
        sendWorkflowPropertiesToSettings: async () => {
          sendPropsCalled = true;
        },
      } as any;

      const mockSerializer = {
        handleCreateWorkflow: async () => false,
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        mockSerializer,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({ type: MESSAGE_TYPES.CREATE_WORKFLOW });

      assert.strictEqual(sendPropsCalled, false);
    });
  });

  suite("DashboardMessageRouter — THEME_VARS_CAPTURED handler", () => {
    function makeRouter() {
      return new DashboardMessageRouter(
        () => {},
        {} as any,
        {} as any,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
    }

    test("applies theme vars sent by the trusted in-panel client", async () => {
      const router = makeRouter();
      let received: Record<string, string> | undefined;
      router.setThemeVarsCapturedCallback((vars) => {
        received = vars;
      });

      await router.route(
        { type: MESSAGE_TYPES.THEME_VARS_CAPTURED, vars: { "--x": "#fff" } },
        { clientTag: PANEL_CLIENT_ID }
      );

      assert.deepStrictEqual(received, { "--x": "#fff" });
    });

    test("ignores theme vars sent by a non-panel (external browser) client", async () => {
      const router = makeRouter();
      let calls = 0;
      router.setThemeVarsCapturedCallback(() => {
        calls++;
      });

      await router.route(
        { type: MESSAGE_TYPES.THEME_VARS_CAPTURED, vars: { "--x": "#fff" } },
        { clientTag: "some-external-dashboard-client" }
      );

      assert.strictEqual(
        calls,
        0,
        "THEME_VARS_CAPTURED from a non-panel client must not update the shared, HTML-embedded theme snapshot"
      );
    });
  });

  suite("DashboardMessageRouter — GENERATE_SERVER_CERT handler", () => {
    test("should forward the active scope to DashboardSettingsSync", async () => {
      let receivedScope: SettingWriteScope | undefined;

      const mockSettingsSync = {
        handleGenerateServerCert: async (
          _postMessage: any,
          scope: SettingWriteScope
        ) => {
          receivedScope = scope;
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({
        type: MESSAGE_TYPES.GENERATE_SERVER_CERT,
        scope: "workspace",
      });

      assert.strictEqual(
        receivedScope,
        "workspace",
        "GENERATE_SERVER_CERT should preserve the active settings scope"
      );
    });
  });

  suite("DashboardMessageRouter — server start, stop and restart", () => {
    function routerWith(calls: string[]): DashboardMessageRouter {
      const mockSettingsSync = {
        handleDisableServer: async () => {
          calls.push("disable");
        },
        handleRestartServer: async () => {
          calls.push("restart");
        },
      } as any;
      return new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
    }

    test("a browser can restart the server but not stop it", async () => {
      const calls: string[] = [];
      const router = routerWith(calls);
      const browser = { postMessage: () => {}, clientTag: "browser:1" };

      await router.route({ type: MESSAGE_TYPES.DISABLE_SERVER }, browser);
      await router.route({ type: MESSAGE_TYPES.RESTART_SERVER }, browser);
      await new Promise((resolve) => setImmediate(resolve));

      assert.deepStrictEqual(calls, ["restart"]);
    });

    test("the panel can stop the server", async () => {
      const calls: string[] = [];
      await routerWith(calls).route({ type: MESSAGE_TYPES.DISABLE_SERVER });
      assert.deepStrictEqual(calls, ["disable"]);
    });
  });

  suite("DashboardMessageRouter — DOWNLOAD_SERVER_CERT handler", () => {
    test("should forward the requesting client's postMessage to DashboardSettingsSync", async () => {
      let received: any;
      const sentinelPostMessage = () => {};

      const mockSettingsSync = {
        handleDownloadServerCert: async (postMessage: any) => {
          received = postMessage;
        },
      } as any;

      const router = new DashboardMessageRouter(
        () => {},
        mockSettingsSync,
        {} as any,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route(
        { type: MESSAGE_TYPES.DOWNLOAD_SERVER_CERT },
        { postMessage: sentinelPostMessage }
      );

      assert.strictEqual(
        received,
        sentinelPostMessage,
        "DOWNLOAD_SERVER_CERT should forward the requesting client's postMessage so the reply routes back to it"
      );
    });
  });

  // ─── handleSetAsDefault ─────────────────────────────────────────────────────

  suite("handleSetAsDefault", () => {
    const defaultsPropertyCoverage = new Set([
      "harness",
      "models.*",
      "additionalArgs.*",
      "agent",
      "skills",
      "secrets",
      "executionMode",
      "resumeSession",
      "priorContext",
      "mcpServers",
      "hooks",
      "errorBehavior",
      "toolPermissions",
      "sandbox",
      "sandboxMode",
      "reasoningEfforts.*",
      "endCondition",
      "preCondition",
      "worktree",
      "usageGuard",
      "trustedExternalRoots",
    ]);

    async function captureSetAsDefaultWrite(
      property: string,
      value: unknown,
      harness?: string
    ): Promise<Array<{ key: string; value: unknown; scope: string }>> {
      const originalSet = configService.set.bind(configService);
      const setCalls: Array<{ key: string; value: unknown; scope: string }> =
        [];

      try {
        configService.set = (async (key, value, scope) => {
          setCalls.push({ key, value, scope });
        }) as typeof configService.set;

        const sync = new DashboardSettingsSync(
          () => {},
          () => undefined
        );
        await sync.handleSetAsDefault(property, value, harness);
      } finally {
        configService.set = originalSet;
      }

      return setCalls;
    }

    test("should keep test coverage in sync with defaults from settings-schema", async () => {
      const schemaPath = path.resolve(
        __dirname,
        "../../../schemas/settings-schema.json"
      );
      const schema = JSON.parse(await fs.readFile(schemaPath, "utf8")) as {
        properties?: {
          defaults?: {
            properties?: Record<string, unknown>;
          };
        };
      };

      const defaultsProperties = Object.keys(
        schema.properties?.defaults?.properties ?? {}
      );
      const normalizedSchemaCoverage = new Set(
        // Preset name lists are configured in settings, not derived from
        // workflow maps by Set as Default.
        defaultsProperties
          .filter(
            (property) =>
              property !== "conditions" &&
              property !== "worktreePresets" &&
              property !== "stepPresets"
          )
          .map((property) => {
            if (property === "models") return "models.*";
            if (property === "additionalArgs") return "additionalArgs.*";
            if (property === "reasoningEfforts") return "reasoningEfforts.*";
            return property;
          })
      );

      assert.deepStrictEqual(
        [...normalizedSchemaCoverage].sort(),
        [...defaultsPropertyCoverage].sort(),
        "Add or update handleSetAsDefault tests when defaults.* changes in settings-schema.json"
      );
    });

    test("should write the expected config path for each schema-backed workflow default", async () => {
      const endCondition = {
        script: "npm test",
        expected: "true",
      };
      const preCondition = {
        script: "npm run lint",
        expected: "0",
      };
      const hook = { event: "postToolUse", command: "echo done" };
      const errorBehavior = {
        onError: "retry",
        maxRetries: 2,
        retryDelaySec: 1.5,
      };

      const cases: Array<{
        property: string;
        value: unknown;
        harness?: string;
        expectedKey: string;
        expectedValue: unknown;
      }> = [
        {
          property: PROMPT_PROPERTIES.HARNESS,
          value: HARNESS_IDS.CODEX_CLI,
          expectedKey: CONFIG_KEYS.DEFAULTS_HARNESS,
          expectedValue: HARNESS_IDS.CODEX_CLI,
        },
        {
          property: PROMPT_PROPERTIES.MODEL,
          value: "gpt-6-sol",
          harness: HARNESS_IDS.CODEX_CLI,
          expectedKey: `${CONFIG_KEYS.DEFAULTS_MODELS}.${HARNESS_IDS.CODEX_CLI}`,
          expectedValue: "gpt-6-sol",
        },
        {
          property: PROMPT_PROPERTIES.ADDITIONAL_ARGS,
          value: "--effort high",
          harness: HARNESS_IDS.CODEX_CLI,
          expectedKey: `${CONFIG_KEYS.DEFAULTS_ADDITIONAL_ARGS}.${HARNESS_IDS.CODEX_CLI}`,
          expectedValue: "--effort high",
        },
        {
          property: PROMPT_PROPERTIES.AGENT,
          value: "default.agent.md",
          expectedKey: CONFIG_KEYS.DEFAULTS_AGENT,
          expectedValue: "default.agent.md",
        },
        {
          property: PROMPT_PROPERTIES.SKILLS,
          value: ["refactor", "test"],
          expectedKey: CONFIG_KEYS.DEFAULTS_SKILLS,
          expectedValue: ["refactor", "test"],
        },
        {
          property: PROMPT_PROPERTIES.SECRETS,
          value: ["API_TOKEN", "DATABASE_PASSWORD"],
          expectedKey: CONFIG_KEYS.DEFAULTS_SECRETS,
          expectedValue: ["API_TOKEN", "DATABASE_PASSWORD"],
        },
        {
          property: PROMPT_PROPERTIES.EXECUTION_MODE,
          value: "headless",
          expectedKey: CONFIG_KEYS.EXECUTION_MODE,
          expectedValue: "headless",
        },
        {
          property: PROMPT_PROPERTIES.RESUME_SESSION,
          value: true,
          expectedKey: CONFIG_KEYS.DEFAULTS_RESUME_SESSION,
          expectedValue: true,
        },
        {
          property: PROMPT_PROPERTIES.PRIOR_CONTEXT,
          value: "last",
          expectedKey: CONFIG_KEYS.DEFAULTS_PRIOR_CONTEXT,
          expectedValue: "last",
        },
        {
          property: PROMPT_PROPERTIES.MCP_SERVERS,
          value: ["ctrlyoke"],
          expectedKey: CONFIG_KEYS.DEFAULTS_MCP_SERVERS,
          expectedValue: ["ctrlyoke"],
        },
        {
          property: PROMPT_PROPERTIES.HOOKS,
          value: [hook],
          expectedKey: CONFIG_KEYS.DEFAULTS_HOOKS,
          expectedValue: [hook],
        },
        {
          property: PROMPT_PROPERTIES.ERROR_BEHAVIOR,
          value: errorBehavior,
          expectedKey: CONFIG_KEYS.DEFAULTS_ERROR_BEHAVIOR,
          expectedValue: errorBehavior,
        },
        {
          property: PROMPT_PROPERTIES.MAX_STEPS,
          value: 25,
          expectedKey: CONFIG_KEYS.QUEUE_MAX_STEPS,
          expectedValue: 25,
        },
        {
          property: PROMPT_PROPERTIES.USAGE_GUARD,
          value: { pauseAtPercentUsed: 85, fallbackHarnesses: ["copilot-cli"] },
          expectedKey: CONFIG_KEYS.DEFAULTS_USAGE_GUARD,
          expectedValue: {
            pauseAtPercentUsed: 85,
            fallbackHarnesses: ["copilot-cli"],
          },
        },
        {
          property: PROMPT_PROPERTIES.USAGE_GUARD,
          value: undefined,
          expectedKey: CONFIG_KEYS.DEFAULTS_USAGE_GUARD,
          expectedValue: null,
        },
        {
          property: PROMPT_PROPERTIES.MAX_STEPS,
          value: -1,
          expectedKey: CONFIG_KEYS.QUEUE_MAX_STEPS,
          expectedValue: -1,
        },
        {
          property: PROMPT_PROPERTIES.TOOL_PERMISSIONS,
          value: {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["read", "write"],
            deniedTools: ["bash"],
          },
          expectedKey: CONFIG_KEYS.DEFAULTS_TOOL_PERMISSIONS,
          expectedValue: {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["read", "write"],
            deniedTools: ["bash"],
          },
        },
        {
          property: PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
          value: ["/shared/docs"],
          expectedKey: CONFIG_KEYS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS,
          expectedValue: ["/shared/docs"],
        },
        {
          // None is a real value, not a reset to "all".
          property: PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
          value: null,
          expectedKey: CONFIG_KEYS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS,
          expectedValue: null,
        },
        {
          property: PROMPT_PROPERTIES.SANDBOX,
          value: true,
          expectedKey: CONFIG_KEYS.DEFAULTS_SANDBOX,
          expectedValue: true,
        },
        {
          // None is a real value, not a reset to the shipped Off.
          property: PROMPT_PROPERTIES.SANDBOX,
          value: null,
          expectedKey: CONFIG_KEYS.DEFAULTS_SANDBOX,
          expectedValue: null,
        },
        {
          property: PROMPT_PROPERTIES.SANDBOX_MODE,
          value: SANDBOX_MODES.READ_ONLY,
          expectedKey: CONFIG_KEYS.DEFAULTS_SANDBOX_MODE,
          expectedValue: SANDBOX_MODES.READ_ONLY,
        },
        {
          // Per harness, like the model.
          property: PROMPT_PROPERTIES.REASONING_EFFORT,
          value: "high",
          harness: HARNESS_IDS.CODEX_CLI,
          expectedKey: `${CONFIG_KEYS.DEFAULTS_REASONING_EFFORTS}.${HARNESS_IDS.CODEX_CLI}`,
          expectedValue: "high",
        },
        {
          // None is a real value, not a reset to inherit.
          property: PROMPT_PROPERTIES.REASONING_EFFORT,
          value: null,
          harness: HARNESS_IDS.CLAUDE_CLI,
          expectedKey: `${CONFIG_KEYS.DEFAULTS_REASONING_EFFORTS}.${HARNESS_IDS.CLAUDE_CLI}`,
          expectedValue: null,
        },
        {
          property: PROMPT_PROPERTIES.TOOL_PERMISSIONS,
          value: { mode: PERMISSION_MODES.NONE },
          expectedKey: CONFIG_KEYS.DEFAULTS_TOOL_PERMISSIONS,
          expectedValue: {
            mode: PERMISSION_MODES.NONE,
            allowedTools: [],
            deniedTools: [],
          },
        },
        {
          property: PROMPT_PROPERTIES.TOOL_PERMISSIONS,
          value: null,
          expectedKey: CONFIG_KEYS.DEFAULTS_TOOL_PERMISSIONS,
          expectedValue: {
            mode: PERMISSION_MODES.NONE,
            allowedTools: [],
            deniedTools: [],
          },
        },
        {
          property: PROMPT_PROPERTIES.END_CONDITION,
          value: endCondition,
          expectedKey: CONFIG_KEYS.DEFAULTS_END_CONDITION,
          expectedValue: endCondition,
        },
        {
          property: PROMPT_PROPERTIES.PRE_CONDITION,
          value: preCondition,
          expectedKey: CONFIG_KEYS.DEFAULTS_PRE_CONDITION,
          expectedValue: preCondition,
        },
        {
          property: PROMPT_PROPERTIES.WORKTREE,
          value: "feature/default",
          expectedKey: CONFIG_KEYS.DEFAULTS_WORKTREE,
          expectedValue: "feature/default",
        },
        {
          property: PROMPT_PROPERTIES.WORKTREE,
          value: false,
          expectedKey: CONFIG_KEYS.DEFAULTS_WORKTREE,
          expectedValue: false,
        },
      ];

      for (const testCase of cases) {
        const setCalls = await captureSetAsDefaultWrite(
          testCase.property,
          testCase.value,
          testCase.harness
        );

        assert.strictEqual(
          setCalls.length,
          1,
          `expected exactly one config write for ${testCase.property}`
        );
        assert.strictEqual(
          setCalls[0].key,
          testCase.expectedKey,
          `unexpected config key for ${testCase.property}`
        );
        assert.deepStrictEqual(
          setCalls[0].value,
          testCase.expectedValue,
          `unexpected config value for ${testCase.property}`
        );
        assert.strictEqual(
          setCalls[0].scope,
          "user",
          `unexpected config scope for ${testCase.property}`
        );
      }
    });

    suite("toolPermissions", () => {
      test("should write defaults.toolPermissions atomically as one config set call", async () => {
        const setCalls = await captureSetAsDefaultWrite(
          PROMPT_PROPERTIES.TOOL_PERMISSIONS,
          {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["read", "write"],
            deniedTools: ["bash"],
          }
        );

        assert.strictEqual(
          setCalls.length,
          1,
          "exactly one config write should be made"
        );
        assert.strictEqual(
          setCalls[0].key,
          CONFIG_KEYS.DEFAULTS_TOOL_PERMISSIONS
        );
        assert.deepStrictEqual(setCalls[0].value, {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["read", "write"],
          deniedTools: ["bash"],
        });
      });

      test("keeps the user's own headless approval defaults", async () => {
        const originalGetLayer = configService.getLayer.bind(configService);
        let setCalls: Array<{ key: string; value: unknown; scope: string }>;
        try {
          configService.getLayer = ((scope) =>
            scope === SETTING_SCOPES.USER
              ? {
                  defaults: {
                    toolPermissions: {
                      mode: PERMISSION_MODES.ALLOW_ALL,
                      headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
                      headlessApprovalTimeoutSec: 90,
                    },
                  },
                }
              : {}) as typeof configService.getLayer;
          setCalls = await captureSetAsDefaultWrite(
            PROMPT_PROPERTIES.TOOL_PERMISSIONS,
            {
              mode: PERMISSION_MODES.CUSTOM,
              allowedTools: ["read"],
              deniedTools: [],
              headlessApprovals: HEADLESS_APPROVAL_POLICIES.DENY,
            }
          );
        } finally {
          configService.getLayer = originalGetLayer;
        }

        assert.strictEqual(setCalls.length, 1);
        assert.deepStrictEqual(setCalls[0].value, {
          headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
          headlessApprovalTimeoutSec: 90,
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["read"],
          deniedTools: [],
        });
      });

      test("writes the headless approval policy and timeout to their own setting", async () => {
        for (const [key, value] of [
          [
            SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVALS,
            HEADLESS_APPROVAL_POLICIES.ASK,
          ],
          [
            SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVAL_TIMEOUT_SEC,
            120,
          ],
        ] as const) {
          const setCalls = await captureSetAsDefaultWrite(key, value);
          assert.deepStrictEqual(
            setCalls.map((call) => [call.key, call.value, call.scope]),
            [[key, value, SETTING_SCOPES.USER]]
          );
        }
      });

      test("should write allowAll, the runtime default, when mode is absent", async () => {
        const setCalls = await captureSetAsDefaultWrite(
          PROMPT_PROPERTIES.TOOL_PERMISSIONS,
          { allowedTools: ["read"] }
        );

        assert.strictEqual(setCalls.length, 1);
        assert.deepStrictEqual(setCalls[0].value, {
          mode: PERMISSION_MODES.ALLOW_ALL,
          allowedTools: ["read"],
          deniedTools: [],
        });
      });
    });
  });
});

suite("DashboardSettingsSync server setting licensing", () => {
  /** Writes each value without remote access and returns what was saved. */
  async function writeWithoutLicense(
    writes: Array<[string, unknown]>,
    isPro = false
  ): Promise<{ saved: string[]; licenseReads: number; feedback: number }> {
    const originalSet = configService.set;
    const saved: string[] = [];
    let licenseReads = 0;
    let feedback = 0;
    try {
      configService.set = (async (key) => {
        saved.push(key);
      }) as typeof configService.set;
      const sync = new DashboardSettingsSync(
        () => undefined,
        () => undefined,
        undefined,
        undefined,
        async () => {
          licenseReads++;
          return { isPro, hasRemoteAccess: false, trialEndsAt: null };
        }
      );
      sync.handleGlobalSettingsLoadRequest = async () => {};
      for (const [key, value] of writes) {
        await sync.handleUpdateGlobalSetting(key, value, "user", (message) => {
          if (
            (message as { type?: string }).type === MESSAGE_TYPES.USER_FEEDBACK
          )
            feedback++;
        });
      }
    } finally {
      configService.set = originalSet;
    }
    return { saved, licenseReads, feedback };
  }

  test("saves network, HTTPS, and hostname settings without remote access, and reads no license for them", async () => {
    const writes: Array<[string, unknown]> = [
      [CONFIG_KEYS.SERVER_BIND_ADDRESS, "0.0.0.0"],
      [CONFIG_KEYS.SERVER_BIND_ADDRESS, "192.168.1.10"],
      [CONFIG_KEYS.SERVER_PUBLIC_HOSTNAME, "my-pc.example.ts.net"],
      [CONFIG_KEYS.SERVER_TLS_ENABLED, true],
      [CONFIG_KEYS.SERVER_TLS_CERT_PATH, "/certs/server.crt"],
      [CONFIG_KEYS.SERVER_TLS_KEY_PATH, "/certs/server.key"],
    ];
    const result = await writeWithoutLicense(writes);
    assert.deepStrictEqual(
      result.saved,
      writes.map(([key]) => key)
    );
    assert.strictEqual(result.licenseReads, 0);
    assert.strictEqual(result.feedback, 0);
  });

  test("custom icon colors still need Pro", async () => {
    const writes: Array<[string, unknown]> = [
      [CONFIG_KEYS.SERVER_ICON_BG_COLOR, "#1076ba"],
      [CONFIG_KEYS.SERVER_ICON_FG_COLOR, "#ffffff"],
    ];
    const free = await writeWithoutLicense(writes);
    assert.deepStrictEqual(free.saved, []);
    assert.strictEqual(free.feedback, 2);
    const pro = await writeWithoutLicense(writes, true);
    assert.strictEqual(pro.saved.length, 2);
  });
});

suite("DashboardSettingsSync SPELLING_ADD_WORD", () => {
  /** Route configService reads and writes of spelling.words through a fake store. */
  async function withSpellingStore(
    initial: Partial<Record<SettingWriteScope, string[]>>,
    run: (
      sync: DashboardSettingsSync,
      store: Partial<Record<SettingWriteScope, string[]>>
    ) => Promise<void>
  ): Promise<void> {
    const store = { ...initial };
    const originalSet = configService.set;
    const originalGetScoped = configService.getScoped;
    try {
      configService.getScoped = ((key: string, scope: SettingWriteScope) =>
        key === CONFIG_KEYS.SPELLING && store[scope]
          ? { words: [...store[scope]!] }
          : undefined) as typeof configService.getScoped;
      configService.set = (async (
        key: string,
        value: unknown,
        scope: SettingWriteScope
      ) => {
        assert.strictEqual(key, CONFIG_KEYS.SPELLING_WORDS);
        // Yield so overlapping adds would interleave without the queue.
        await new Promise((resolve) => setTimeout(resolve, 5));
        store[scope] = value as string[];
      }) as typeof configService.set;
      const sync = new DashboardSettingsSync(
        () => {},
        () => undefined
      );
      sync.handleGlobalSettingsLoadRequest = async () => {};
      await run(sync, store);
    } finally {
      configService.set = originalSet;
      configService.getScoped = originalGetScoped;
    }
  }

  test("appends to the user list, starting from the default when it was never set", async () => {
    await withSpellingStore({}, async (sync, store) => {
      await sync.handleSpellingAddWord("frobnicate", "user", () => {});
      assert.deepStrictEqual(store.user, [
        ...CTRLYOKE_SETTINGS_DEFAULTS.spelling.words,
        "frobnicate",
      ]);
      assert.strictEqual(store.workspace, undefined);
    });
  });

  test("keeps both words when two adds arrive at once", async () => {
    await withSpellingStore({ workspace: ["alpha"] }, async (sync, store) => {
      await Promise.all([
        sync.handleSpellingAddWord("beta", "workspace", () => {}),
        sync.handleSpellingAddWord("gamma", "workspace", () => {}),
      ]);
      assert.deepStrictEqual(store.workspace, ["alpha", "beta", "gamma"]);
    });
  });

  test("ignores a word already listed and rejects invalid words", async () => {
    await withSpellingStore({ user: ["alpha"] }, async (sync, store) => {
      await sync.handleSpellingAddWord("alpha", "user", () => {});
      await sync.handleSpellingAddWord("two words", "user", () => {});
      await sync.handleSpellingAddWord("   ", "user", () => {});
      assert.deepStrictEqual(store.user, ["alpha"]);
    });
  });
});

suite("DashboardSettingsSync global setting write failures", () => {
  test("notifies the user and reloads settings when the write rejects", async () => {
    const originalSet = configService.set;
    const feedback: unknown[] = [];
    let reloadCount = 0;
    try {
      configService.set = async () => {
        throw new Error("settings file contains invalid JSON");
      };
      const sync = new DashboardSettingsSync(
        () => {},
        () =>
          ({
            getUserFeedbackSink: () => ({
              notify: (message: unknown) => feedback.push(message),
            }),
          }) as any
      );
      sync.handleGlobalSettingsLoadRequest = async () => {
        reloadCount++;
      };

      await sync.handleUpdateGlobalSetting(
        "ui.showCostEstimates",
        false,
        "user",
        () => {}
      );

      assert.strictEqual(feedback.length, 1);
      assert.match(
        JSON.stringify(feedback[0]),
        /settings file contains invalid JSON/
      );
      assert.strictEqual(reloadCount, 1);
    } finally {
      configService.set = originalSet;
    }
  });
});

suite("DashboardMessageRouter — UPDATE_GLOBAL_SETTING handler", () => {
  test("awaits a rejected settings handler before completing the route", async () => {
    let rejectHandler!: (error: Error) => void;
    const handlerPromise = new Promise<void>((_resolve, reject) => {
      rejectHandler = reject;
    });
    const mockSettingsSync = {
      handleUpdateGlobalSetting: () => handlerPromise,
    } as any;
    const router = new DashboardMessageRouter(
      () => {},
      mockSettingsSync,
      {} as any,
      () => undefined,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    let routeCompleted = false;
    const routePromise = router
      .route({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: "ui.showCostEstimates",
        value: false,
        scope: "user",
      })
      .then(() => {
        routeCompleted = true;
      });

    await Promise.resolve();
    assert.strictEqual(routeCompleted, false);
    rejectHandler(new Error("write rejected"));
    await routePromise;
    assert.strictEqual(routeCompleted, true);
  });
});

suite("DashboardSettingsSync external root decisions", () => {
  test("approves a newly browsed workspace root immediately", async () => {
    const originalSet = configService.set;
    const originalShowOpenDialog = vscode.window.showOpenDialog;
    const originalGetRoots = ConfigurationUtils.getTrustedExternalRootsByScope;
    const originalSetDecisions = externalRootsTrustStore.setDecisions;
    const restoreWorkspaceFolders = snapshotProperty(
      vscode.workspace,
      "workspaceFolders"
    );
    const workspaceRoot = externalRootTestPath("workspace");
    const newRoot = externalRootTestPath("external");
    const writes: unknown[] = [];
    const decisions: unknown[] = [];

    try {
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [{ uri: vscode.Uri.file(workspaceRoot) }],
        configurable: true,
      });
      Object.defineProperty(vscode.window, "showOpenDialog", {
        value: async () => [vscode.Uri.file(newRoot)],
        configurable: true,
      });
      ConfigurationUtils.getTrustedExternalRootsByScope = () => ({
        user: [],
        workspace: [],
      });
      configService.set = (async (...args: unknown[]) => {
        writes.push(args);
      }) as typeof configService.set;
      externalRootsTrustStore.setDecisions = (async (...args: unknown[]) => {
        decisions.push(args);
      }) as typeof externalRootsTrustStore.setDecisions;

      const sync = new DashboardSettingsSync(
        () => {},
        () => undefined,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot, async () => newRoot)
      );
      sync.handleGlobalSettingsLoadRequest = async () => {};
      await sync.handleBrowseAndAddExternalRoot("workspace");

      assert.deepStrictEqual(writes, [
        [
          CONFIG_KEYS.PERMISSIONS_TRUSTED_EXTERNAL_ROOTS,
          [newRoot],
          "workspace",
        ],
      ]);
      assert.deepStrictEqual(decisions, [
        [
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
          [newRoot],
          TRUST_DECISIONS.ALLOW,
        ],
      ]);
    } finally {
      configService.set = originalSet;
      ConfigurationUtils.getTrustedExternalRootsByScope = originalGetRoots;
      externalRootsTrustStore.setDecisions = originalSetDecisions;
      Object.defineProperty(vscode.window, "showOpenDialog", {
        value: originalShowOpenDialog,
        configurable: true,
      });
      restoreWorkspaceFolders();
    }
  });

  test("adds and approves a browsed workflow root without changing global settings", async () => {
    const originalShowOpenDialog = vscode.window.showOpenDialog;
    const originalGetRoots = ConfigurationUtils.getTrustedExternalRootsByScope;
    const originalSetDecisions = externalRootsTrustStore.setDecisions;
    const workspaceRoot = externalRootTestPath("workflow-workspace");
    const inheritedRoot = externalRootTestPath("workflow-inherited");
    const newRoot = externalRootTestPath("workflow-new");
    const decisions: unknown[] = [];
    const approvalsPublishedFor: string[] = [];
    let updatedRoots: string[] | undefined;

    try {
      Object.defineProperty(vscode.window, "showOpenDialog", {
        value: async () => [vscode.Uri.file(newRoot)],
        configurable: true,
      });
      ConfigurationUtils.getTrustedExternalRootsByScope = () => ({
        user: [inheritedRoot],
        workspace: [],
      });
      externalRootsTrustStore.setDecisions = (async (...args: unknown[]) => {
        decisions.push(args);
      }) as typeof externalRootsTrustStore.setDecisions;

      const sync = new DashboardSettingsSync(
        () => {},
        () =>
          ({
            getActivePromptQueue: () => ({
              getWorkflowFile: () => ({ trustedExternalRoots: undefined }),
            }),
            publishWorkflowExternalRootsApprovalState: (clientId: string) => {
              approvalsPublishedFor.push(clientId);
            },
            updateWorkflowTrustedExternalRootsForClient: async (
              _clientId: string,
              roots: readonly string[]
            ) => {
              updatedRoots = [...roots];
            },
          }) as any,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot, async () => newRoot)
      );
      sync.sendWorkflowPropertiesToSettings = async () => {};

      await sync.handleBrowseAndAddExternalRoot(
        "workspace",
        undefined,
        {
          workspaceRoot,
          workflowSourcePath: `${workspaceRoot}\\workflow.json`,
        },
        "panel"
      );

      assert.deepStrictEqual(updatedRoots, [inheritedRoot, newRoot]);
      assert.deepStrictEqual(approvalsPublishedFor, ["panel"]);
      assert.deepStrictEqual(decisions, [
        [
          ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
            workspaceRoot,
            `${workspaceRoot}\\workflow.json`
          ),
          [newRoot],
          TRUST_DECISIONS.ALLOW,
        ],
      ]);
    } finally {
      ConfigurationUtils.getTrustedExternalRootsByScope = originalGetRoots;
      externalRootsTrustStore.setDecisions = originalSetDecisions;
      Object.defineProperty(vscode.window, "showOpenDialog", {
        value: originalShowOpenDialog,
        configurable: true,
      });
    }
  });

  test("seeds a browsed workflow root from approved roots only, excluding pending/denied workspace roots", async () => {
    const originalShowOpenDialog = vscode.window.showOpenDialog;
    const originalGetRoots = ConfigurationUtils.getTrustedExternalRootsByScope;
    const originalGetApprovedRoots = externalRootsTrustStore.getApprovedRoots;
    const originalSetDecisions = externalRootsTrustStore.setDecisions;
    const workspaceRoot = externalRootTestPath("workflow-workspace-mixed");
    const approvedWorkspaceRoot = externalRootTestPath("workflow-approved");
    const pendingWorkspaceRoot = externalRootTestPath("workflow-pending");
    const newRoot = externalRootTestPath("workflow-new-mixed");
    let updatedRoots: string[] | undefined;

    try {
      Object.defineProperty(vscode.window, "showOpenDialog", {
        value: async () => [vscode.Uri.file(newRoot)],
        configurable: true,
      });
      ConfigurationUtils.getTrustedExternalRootsByScope = () => ({
        user: [],
        workspace: [approvedWorkspaceRoot, pendingWorkspaceRoot],
      });
      externalRootsTrustStore.getApprovedRoots = ((
        _scopeIdentity: string,
        candidateRoots: readonly string[]
      ) =>
        candidateRoots.filter(
          (root) => root === approvedWorkspaceRoot
        )) as typeof externalRootsTrustStore.getApprovedRoots;
      externalRootsTrustStore.setDecisions =
        (async () => {}) as typeof externalRootsTrustStore.setDecisions;

      const sync = new DashboardSettingsSync(
        () => {},
        () =>
          ({
            getActivePromptQueue: () => ({
              getWorkflowFile: () => ({ trustedExternalRoots: undefined }),
            }),
            publishWorkflowExternalRootsApprovalState: () => {},
            updateWorkflowTrustedExternalRootsForClient: async (
              _clientId: string,
              roots: readonly string[]
            ) => {
              updatedRoots = [...roots];
            },
          }) as any,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot, async () => newRoot)
      );
      sync.sendWorkflowPropertiesToSettings = async () => {};

      await sync.handleBrowseAndAddExternalRoot(
        "workspace",
        undefined,
        {
          workspaceRoot,
          workflowSourcePath: `${workspaceRoot}\\workflow.json`,
        },
        "panel"
      );

      assert.deepStrictEqual(updatedRoots, [approvedWorkspaceRoot, newRoot]);
    } finally {
      ConfigurationUtils.getTrustedExternalRootsByScope = originalGetRoots;
      externalRootsTrustStore.getApprovedRoots = originalGetApprovedRoots;
      externalRootsTrustStore.setDecisions = originalSetDecisions;
      Object.defineProperty(vscode.window, "showOpenDialog", {
        value: originalShowOpenDialog,
        configurable: true,
      });
    }
  });

  test("approves newly added workspace roots through the setting update path", async () => {
    const originalSet = configService.set;
    const originalGetRoots = ConfigurationUtils.getTrustedExternalRootsByScope;
    const originalSetDecisions = externalRootsTrustStore.setDecisions;
    const restoreWorkspaceFolders = snapshotProperty(
      vscode.workspace,
      "workspaceFolders"
    );
    const workspaceRoot = externalRootTestPath("workspace");
    const oldRoot = externalRootTestPath("old");
    const newRoot = externalRootTestPath("new");
    const decisions: unknown[] = [];

    try {
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [{ uri: vscode.Uri.file(workspaceRoot) }],
        configurable: true,
      });
      ConfigurationUtils.getTrustedExternalRootsByScope = () => ({
        user: [],
        workspace: [oldRoot],
      });
      configService.set = (async () => {}) as typeof configService.set;
      externalRootsTrustStore.setDecisions = (async (...args: unknown[]) => {
        decisions.push(args);
      }) as typeof externalRootsTrustStore.setDecisions;

      const sync = new DashboardSettingsSync(
        () => {},
        () => undefined,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot)
      );
      sync.handleGlobalSettingsLoadRequest = async () => {};
      await sync.handleUpdateGlobalSetting(
        CONFIG_KEYS.PERMISSIONS_TRUSTED_EXTERNAL_ROOTS,
        [oldRoot, newRoot],
        "workspace",
        () => {}
      );

      assert.deepStrictEqual(decisions, [
        [
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
          [newRoot],
          TRUST_DECISIONS.ALLOW,
        ],
      ]);
    } finally {
      configService.set = originalSet;
      ConfigurationUtils.getTrustedExternalRootsByScope = originalGetRoots;
      externalRootsTrustStore.setDecisions = originalSetDecisions;
      restoreWorkspaceFolders();
    }
  });

  test("updates a workspace decision without changing the request list", async () => {
    const originalSetDecisions = externalRootsTrustStore.setDecisions;
    const restoreWorkspaceFolders = snapshotProperty(
      vscode.workspace,
      "workspaceFolders"
    );
    const workspaceRoot = externalRootTestPath("workspace");
    const root = externalRootTestPath("root");
    const decisions: unknown[] = [];

    try {
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [{ uri: vscode.Uri.file(workspaceRoot) }],
        configurable: true,
      });
      externalRootsTrustStore.setDecisions = (async (...args: unknown[]) => {
        decisions.push(args);
      }) as typeof externalRootsTrustStore.setDecisions;

      const sync = new DashboardSettingsSync(
        () => {},
        () => undefined,
        undefined,
        undefined,
        undefined,
        nodeSettingsHost(workspaceRoot)
      );
      sync.handleGlobalSettingsLoadRequest = async () => {};
      await sync.handleUpdateExternalRootDecision(
        "workspace",
        root,
        TRUST_DECISIONS.ALLOW
      );

      assert.deepStrictEqual(decisions, [
        [
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
          [root],
          TRUST_DECISIONS.ALLOW,
        ],
      ]);
    } finally {
      externalRootsTrustStore.setDecisions = originalSetDecisions;
      restoreWorkspaceFolders();
    }
  });
});

suite("DashboardSettingsSync default agent folders", () => {
  const workspaceRoot = externalRootTestPath("default-workspace");
  const trusted = externalRootTestPath("default-trusted");
  const workspaceTrusted = externalRootTestPath("default-workspace-trusted");
  const agentOnly = externalRootTestPath("default-agent-only");
  const newRoot = externalRootTestPath("default-new");
  const originals = {
    get: configService.get,
    getLayer: configService.getLayer,
    getRoots: ConfigurationUtils.getTrustedExternalRootsByScope,
    setDecisions: externalRootsTrustStore.setDecisions,
  };

  afterEach(() => {
    configService.get = originals.get;
    configService.getLayer = originals.getLayer;
    ConfigurationUtils.getTrustedExternalRootsByScope = originals.getRoots;
    externalRootsTrustStore.setDecisions = originals.setDecisions;
  });

  function setDefault(layers: Partial<Record<SettingWriteScope, unknown>>) {
    const effective =
      layers.workspace !== undefined ? layers.workspace : layers.user;
    const defaults = {
      ...(originals.get.call(
        configService,
        CONFIG_KEYS.DEFAULTS
      ) as typeof CTRLYOKE_SETTINGS_DEFAULTS.defaults),
      trustedExternalRoots: effective === undefined ? "all" : effective,
    };
    configService.get = ((key: string) =>
      key === CONFIG_KEYS.DEFAULTS
        ? defaults
        : originals.get.call(
            configService,
            key as "defaults"
          )) as typeof configService.get;
    configService.getLayer = ((scope: SettingWriteScope) =>
      layers[scope] === undefined
        ? {}
        : {
            defaults: { trustedExternalRoots: layers[scope] },
          }) as typeof configService.getLayer;
  }

  function createSync() {
    const writes: unknown[][] = [];
    const sync = new DashboardSettingsSync(
      () => {},
      () => undefined,
      undefined,
      undefined,
      undefined,
      nodeSettingsHost(workspaceRoot, async () => newRoot)
    );
    sync.handleUpdateGlobalSetting = async (key, value, scope) => {
      writes.push([key, value, scope]);
    };
    return { sync, writes };
  }

  function browse(sync: DashboardSettingsSync, scope: SettingWriteScope) {
    return sync.handleBrowseAndAddExternalRoot(
      scope,
      () => {},
      undefined,
      PANEL_CLIENT_ID,
      SETTING_PATHS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS
    );
  }

  function trustFolders(): void {
    ConfigurationUtils.getTrustedExternalRootsByScope = () => ({
      user: [trusted],
      workspace: [],
    });
  }

  const cases: Array<{
    name: string;
    layers: Partial<Record<SettingWriteScope, unknown>>;
    scope: SettingWriteScope;
    expected: string[];
  }> = [
    {
      name: "appends to the scope's list",
      layers: { user: [agentOnly] },
      scope: "user",
      expected: [agentOnly, newRoot],
    },
    {
      name: "starts a workspace list from the inherited user list",
      layers: { user: [agentOnly] },
      scope: "workspace",
      expected: [agentOnly, newRoot],
    },
    {
      name: "starts from the trusted folders when the default is all",
      layers: {},
      scope: "workspace",
      expected: [trusted, newRoot],
    },
    {
      name: "keeps a workspace list out of the user's list",
      layers: { workspace: [workspaceTrusted] },
      scope: "user",
      expected: [trusted, newRoot],
    },
    {
      name: "starts empty when the default is None",
      layers: { user: null },
      scope: "user",
      expected: [newRoot],
    },
  ];

  for (const { name, layers, scope, expected } of cases) {
    test(`browsing for the default list ${name}`, async () => {
      trustFolders();
      setDefault(layers);
      const { sync, writes } = createSync();

      await browse(sync, scope);

      assert.deepStrictEqual(writes, [
        [CONFIG_KEYS.DEFAULTS_TRUSTED_EXTERNAL_ROOTS, expected, scope],
      ]);
    });
  }

  test("browsing a folder already in the default list writes nothing", async () => {
    setDefault({ user: [newRoot] });
    const { sync, writes } = createSync();

    await browse(sync, "user");

    assert.deepStrictEqual(writes, []);
  });

  test("a browsed workflow root starts from the default folders", async () => {
    ConfigurationUtils.getTrustedExternalRootsByScope = () => ({
      user: [trusted, workspaceTrusted],
      workspace: [],
    });
    setDefault({ user: [agentOnly] });
    externalRootsTrustStore.setDecisions =
      (async () => {}) as typeof externalRootsTrustStore.setDecisions;
    let updatedRoots: string[] | undefined;
    const sync = new DashboardSettingsSync(
      () => {},
      () =>
        ({
          getActivePromptQueue: () => ({
            getWorkflowFile: () => ({ trustedExternalRoots: undefined }),
          }),
          publishWorkflowExternalRootsApprovalState: () => {},
          updateWorkflowTrustedExternalRootsForClient: async (
            _clientId: string,
            roots: readonly string[]
          ) => {
            updatedRoots = [...roots];
          },
        }) as any,
      undefined,
      undefined,
      undefined,
      nodeSettingsHost(workspaceRoot, async () => newRoot)
    );
    sync.sendWorkflowPropertiesToSettings = async () => {};

    await sync.handleBrowseAndAddExternalRoot("workspace", undefined, {
      workspaceRoot,
      workflowSourcePath: path.join(workspaceRoot, "workflow.json"),
    });

    assert.deepStrictEqual(updatedRoots, [agentOnly, newRoot]);
  });

  for (const value of [null, "all", ["/shared/docs"]] as const) {
    test(`mirrors the default ${JSON.stringify(value)} to the webview`, () => {
      setDefault({ user: value });
      const { sync } = createSync();

      assert.deepStrictEqual(
        sync.buildGlobalSettings().defaultTrustedExternalRoots,
        value
      );
    });
  }
});

function externalRootTestPath(name: string): string {
  return path.join(
    os.tmpdir(),
    `cy-wss-external-root-${name}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`
  );
}

suite("DashboardMessageRouter stable run actions", () => {
  const runAddress = {
    workflowKey: "workflow-a" as never,
    kind: "run" as const,
    runRef: "run-2026-07-20T10-30-00-000Z" as never,
  };

  function makeRouter(calls: string[], initialized: boolean = true) {
    const orchestrator = {
      isInitialized: () => initialized,
      publishViewIdentityToViewers: async () => undefined,
      executeDraftAtAddress: async () => calls.push("draft"),
      seedAndExecuteAtRun: async () => {
        calls.push("seed");
        return { runRef: "run-2026-07-20T11-00-00-000Z" as never };
      },
      startNewRunInsteadAtRun: async () => {
        calls.push("start-instead");
        return { runRef: "run-2026-07-20T11-00-00-000Z" as never };
      },
      continueAtRun: async () => calls.push("continue"),
      appendAndContinueAtRun: async () => calls.push("append"),
      pauseAtRun: async () => calls.push("pause"),
      cancelPauseAtRun: async () => calls.push("cancel-pause"),
      resumeAtRun: async () => calls.push("resume"),
      stopAtRun: async () => calls.push("stop"),
    } as any;
    return new DashboardMessageRouter(
      () => {},
      {} as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
  }

  test("routes every stable-address run action without an instance-id alias", async () => {
    const calls: string[] = [];
    const router = makeRouter(calls);
    const revision = {
      address: runAddress,
      expectedDefinitionRevision: 2,
      expectedDescriptorRevision: 5,
    };

    await router.route({
      type: MESSAGE_TYPES.EXECUTE_DRAFT,
      ...revision,
      address: {
        workflowKey: runAddress.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    await router.route({ type: MESSAGE_TYPES.SEED_NEW_RUN, ...revision });
    await router.route({
      type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
      ...revision,
    });
    await router.route({ type: MESSAGE_TYPES.CONTINUE_RUN, ...revision });
    await router.route({
      type: MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN,
      ...revision,
      tail: [{ prompt: "tail" }],
    });
    await router.route({ type: MESSAGE_TYPES.PAUSE_RUN, address: runAddress });
    await router.route({
      type: MESSAGE_TYPES.CANCEL_PAUSE_RUN,
      address: runAddress,
    });
    await router.route({ type: MESSAGE_TYPES.RESUME_RUN, address: runAddress });
    await router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runAddress });

    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(calls, [
      "draft",
      "seed",
      "start-instead",
      "continue",
      "append",
      "pause",
      "cancel-pause",
      "resume",
      "stop",
    ]);
  });

  test("refuses run-starting actions until the orchestrator finished initializing", async () => {
    const calls: string[] = [];
    const router = makeRouter(calls, false);
    const revision = {
      address: runAddress,
      expectedDefinitionRevision: 2,
      expectedDescriptorRevision: 5,
    };

    await router.route({
      type: MESSAGE_TYPES.EXECUTE_DRAFT,
      ...revision,
      address: {
        workflowKey: runAddress.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    await router.route({ type: MESSAGE_TYPES.SEED_NEW_RUN, ...revision });
    await router.route({
      type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
      ...revision,
    });
    await router.route({ type: MESSAGE_TYPES.CONTINUE_RUN, ...revision });
    await router.route({
      type: MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN,
      ...revision,
      tail: [{ prompt: "tail" }],
    });
    await router.route({ type: MESSAGE_TYPES.RESUME_RUN, address: runAddress });

    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(
      calls,
      [],
      "no run may start while the extension is still starting up"
    );
  });

  test("still honors pause, cancel-pause and stop during startup", async () => {
    const calls: string[] = [];
    const router = makeRouter(calls, false);

    await router.route({ type: MESSAGE_TYPES.PAUSE_RUN, address: runAddress });
    await router.route({
      type: MESSAGE_TYPES.CANCEL_PAUSE_RUN,
      address: runAddress,
    });
    await router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runAddress });

    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(calls, ["pause", "cancel-pause", "stop"]);
  });

  test("a rejected discard or set-start-position republishes the authoritative revisions", async () => {
    const emitted: any[] = [];
    const identityClients: string[] = [];
    const orchestrator = {
      discardContinuationAtRun: async () => {
        throw new Error("Descriptor revision conflict: expected 5, found 6");
      },
      setStartPositionAtRun: async () => {
        throw new Error("Descriptor revision conflict: expected 5, found 6");
      },
      publishViewIdentityToViewers: async (clientId: string) => {
        identityClients.push(clientId);
        return {
          type: MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY,
          address: runAddress,
          definitionRevision: 3,
          descriptorRevision: 6,
        };
      },
    } as any;
    const router = new DashboardMessageRouter(
      (message: unknown) => emitted.push(message),
      {} as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    await router.route({
      type: MESSAGE_TYPES.DISCARD_CONTINUATION,
      address: runAddress,
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 5,
      confirmEditedSuffix: false,
    });
    await router.route({
      type: MESSAGE_TYPES.SET_START_POSITION,
      address: runAddress,
      toIndex: 1,
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 5,
    });
    await new Promise((resolve) => setImmediate(resolve));

    // Without the republish, the stale client revision made every following
    // click fail identically — the header read as a dead button.
    assert.strictEqual(identityClients.length, 2);
    const failures = emitted.filter(
      (message) => message.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
    );
    assert.deepStrictEqual(
      failures.map((message) => message.action),
      ["discard continuation", "set start position"]
    );
    const identities = emitted.filter(
      (message) => message.type === MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY
    );
    assert.strictEqual(identities.length, 2);
    assert.strictEqual(identities[0].descriptorRevision, 6);
  });

  test("discard continuation with unsaved suffix edits asks the webview to confirm instead of a native dialog", async () => {
    const emitted: any[] = [];
    const orchestrator = {
      discardContinuationAtRun: async () => ({
        discarded: false,
        hasSuffixEdits: true,
      }),
    } as any;
    const router = new DashboardMessageRouter(
      (message: unknown) => emitted.push(message),
      {} as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    await router.route({
      type: MESSAGE_TYPES.DISCARD_CONTINUATION,
      address: runAddress,
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 5,
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepStrictEqual(
      emitted.filter(
        (message) =>
          message.type === MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED
      ),
      [
        {
          type: MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED,
          action: "discardContinuation",
          address: runAddress,
          expectedDefinitionRevision: 3,
          expectedDescriptorRevision: 5,
        },
      ]
    );
  });

  test("start new run instead with unsaved suffix edits asks the webview to confirm instead of a native dialog", async () => {
    const emitted: any[] = [];
    const orchestrator = {
      isInitialized: () => true,
      startNewRunInsteadAtRun: async () => ({ hasSuffixEdits: true }),
    } as any;
    const router = new DashboardMessageRouter(
      (message: unknown) => emitted.push(message),
      {} as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    await router.route({
      type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
      address: runAddress,
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 5,
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepStrictEqual(
      emitted.filter(
        (message) =>
          message.type === MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED
      ),
      [
        {
          type: MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED,
          action: "startNewRunInstead",
          address: runAddress,
          expectedDefinitionRevision: 3,
          expectedDescriptorRevision: 5,
        },
      ]
    );
  });
});

suite("DashboardMessageRouter APPEND_FILE routing", () => {
  const runAddress = {
    workflowKey: "workflow-a" as never,
    kind: "run" as const,
    runRef: "run-2026-07-20T10-30-00-000Z" as never,
  };

  // Fully-qualified so the router's workspace-relative resolution is the
  // identity here — these tests are about mutation routing, and path resolution
  // has its own coverage in DashboardMessageRouter.test.ts.
  const absoluteDir = path.sep === "\\" ? "C:\\fake" : "/fake";

  function makeRouter(calls: Array<{ mutation: unknown; filePath: unknown }>) {
    const orchestrator = {
      appendFromFileForClient: async (mutation: unknown, filePath: unknown) => {
        calls.push({ mutation, filePath });
      },
    } as any;
    return new DashboardMessageRouter(
      () => {},
      {} as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
  }

  test("passes a run-kind mutation through to appendFromFileForClient", async () => {
    const calls: Array<{ mutation: unknown; filePath: unknown }> = [];
    const router = makeRouter(calls);
    const mutation = {
      address: runAddress,
      expectedDefinitionRevision: 2,
      expectedDescriptorRevision: 5,
    };

    const filePath = path.join(absoluteDir, "prompts.ctrlyoke.yaml");
    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath,
      mutation,
    });

    assert.deepStrictEqual(calls, [{ mutation, filePath }]);
  });

  test("passes no mutation through when the client has no addressed context", async () => {
    const calls: Array<{ mutation: unknown; filePath: unknown }> = [];
    const router = makeRouter(calls);

    const filePath = path.join(absoluteDir, "legacy.ctrlyoke.yaml");
    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath,
    });

    assert.deepStrictEqual(calls, [{ mutation: undefined, filePath }]);
  });
});

/**
 * A dispatch entry that is deliberately fire-and-forget (so long-running
 * execution cannot deadlock the shared route queue) keeps running after
 * `route()` has already returned. While the router held the sending client's
 * scope in mutable fields and restored them in a `finally`, every scope read
 * that happened after an `await` inside such a handler saw the *next* (usually
 * panel) client. The failure reply and the republished revisions were then
 * posted to the panel, leaving the client that actually failed wedged on a
 * superseded `definitionRevision` — the exact wedge `reportActionFailure`
 * exists to prevent.
 */
suite("DashboardMessageRouter client scoping", () => {
  const draftAddress = {
    workflowKey: "workflow-a" as never,
    kind: "draft" as const,
  };

  test("a detached handler's failure reply reaches the originating client, not the panel", async () => {
    const panelMessages: any[] = [];
    const browserMessages: any[] = [];
    const identityClientIds: string[] = [];

    let signalDone: () => void = () => {};
    const identityPublished = new Promise<void>((resolve) => {
      signalDone = resolve;
    });

    const orchestrator = {
      isInitialized: () => true,
      executeDraftAtAddress: async () => {
        // Suspend once so `route()` has already resolved before this handler
        // resumes — precisely the window the restore used to fire in.
        await Promise.resolve();
        throw new Error("superseded definitionRevision");
      },
      publishViewIdentityToViewers: async (clientId: string) => {
        identityClientIds.push(clientId);
        signalDone();
        return { type: MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, clientId };
      },
    } as any;

    const router = new DashboardMessageRouter(
      (message: unknown) => panelMessages.push(message),
      {} as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    const originalShowError = vscode.window.showErrorMessage;
    (vscode.window as any).showErrorMessage = () => Promise.resolve(undefined);
    try {
      await router.route(
        {
          type: MESSAGE_TYPES.EXECUTE_DRAFT,
          address: draftAddress,
          expectedDefinitionRevision: 2,
          expectedDescriptorRevision: 5,
        },
        {
          postMessage: (message: unknown) => browserMessages.push(message),
          clientTag: "browser:1",
        }
      );
      await identityPublished;
    } finally {
      (vscode.window as any).showErrorMessage = originalShowError;
    }

    assert.deepStrictEqual(
      identityClientIds,
      ["browser:1"],
      "revisions must be republished for the client that failed"
    );
    assert.ok(
      browserMessages.some(
        (m) => m.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      ),
      "the failing client must be told its action failed"
    );
    assert.deepStrictEqual(
      panelMessages,
      [],
      "nothing may leak to the panel transport"
    );
  });
});

suite("DashboardSettingsSync workflow folder approvals", () => {
  const CLIENT = "browser:approvals";
  let roots: IsolatedExternalRoots;
  let filePath: string;
  let sourcePath: string;
  let undecided: string;
  let denied: string;
  let added: string;
  let published: number;

  setup(async () => {
    roots = await isolateExternalRoots();
    filePath = path.join(roots.home, "working.json");
    sourcePath = path.join(roots.workspace, "flow.ctrlyoke.yaml");
    undecided = path.join(roots.home, "undecided");
    denied = path.join(roots.home, "denied");
    added = path.join(roots.home, "added");
    published = 0;
    await externalRootsTrustStore.setDecisions(
      identity(),
      [denied],
      TRUST_DECISIONS.DENY
    );
  });

  teardown(async () => {
    await roots.restore();
  });

  const identity = () =>
    ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
      roots.workspace,
      sourcePath
    );
  const decisions = () =>
    [undecided, denied, added].map((root) =>
      externalRootsTrustStore.getDecision(identity(), root)
    );
  const UNTOUCHED = [undefined, TRUST_DECISIONS.DENY, undefined];

  /** A sync whose orchestrator writes properties into one definition file. */
  async function syncFor(
    definition: Record<string, unknown>,
    overrides: Record<string, unknown> = {}
  ) {
    await fs.writeFile(filePath, JSON.stringify(definition));
    const orchestrator = {
      ...makeOrchestrator(filePath, filePath),
      getViewSourceDefinitionPath: async () => sourcePath,
      updateWorkingFileProperties: async (
        _mutation: unknown,
        properties: Record<string, unknown>
      ) => {
        const current = JSON.parse(await fs.readFile(filePath, "utf-8"));
        await fs.writeFile(
          filePath,
          JSON.stringify({ ...current, ...properties })
        );
        return { workingFile: {}, appliedKeys: Object.keys(properties) };
      },
      publishWorkflowExternalRootsApprovalStates: () => {
        published += 1;
      },
      ...overrides,
    };
    const sync = new DashboardSettingsSync(
      () => {},
      () => orchestrator as any,
      undefined,
      undefined,
      undefined,
      nodeSettingsHost(roots.workspace)
    );
    sync.sendWorkflowPropertiesToSettings = async () => {};
    return (properties: Record<string, unknown>, restoreUndoSnapshot = false) =>
      sync.handleUpdateWorkflowProperties(
        undefined,
        properties,
        () => {},
        CLIENT,
        undefined,
        restoreUndoSnapshot
      );
  }

  test("an unrelated edit, undo, and redo approve nothing", async () => {
    const list = [undecided, denied];
    const write = await syncFor({ trustedExternalRoots: list });

    await write({ model: "other" });
    // The whole property set comes back with an unrelated edit, undo, and redo.
    await write({ trustedExternalRoots: list, model: "other" });
    assert.deepStrictEqual(decisions(), UNTOUCHED);
    await write({ trustedExternalRoots: list, model: undefined }, true);
    assert.deepStrictEqual(decisions(), UNTOUCHED);
    await write({ trustedExternalRoots: list, model: "other" }, true);
    assert.deepStrictEqual(decisions(), UNTOUCHED);
  });

  test("adding a folder approves only that folder, through undo and redo", async () => {
    const before = [undecided, denied];
    const write = await syncFor({ trustedExternalRoots: before });
    const approvedOnlyAdded = [
      undefined,
      TRUST_DECISIONS.DENY,
      TRUST_DECISIONS.ALLOW,
    ];

    await write({ trustedExternalRoots: [...before, added] });
    assert.deepStrictEqual(decisions(), approvedOnlyAdded);
    await write({ trustedExternalRoots: before }, true);
    await write({ trustedExternalRoots: [...before, added] }, true);
    assert.deepStrictEqual(decisions(), approvedOnlyAdded);
  });

  test("undo and redo never approve, even a folder they put back", async () => {
    const write = await syncFor({});

    await write({ trustedExternalRoots: [added] }, true);

    assert.strictEqual(
      externalRootsTrustStore.getDecision(identity(), added),
      undefined
    );
  });

  test("switching an inheriting workflow to a list approves its entries", async () => {
    const write = await syncFor({});

    await write({ trustedExternalRoots: [undecided, added] });

    assert.deepStrictEqual(decisions(), [
      TRUST_DECISIONS.ALLOW,
      TRUST_DECISIONS.DENY,
      TRUST_DECISIONS.ALLOW,
    ]);
  });

  test("an inline view is compared with the list it holds", async () => {
    const write = await syncFor(
      {},
      {
        viewsInlineProjection: () => true,
        getViewDefinition: async () => ({
          definition: { trustedExternalRoots: [undecided] },
        }),
      }
    );

    await write({ trustedExternalRoots: [undecided, added] });

    assert.deepStrictEqual(decisions(), [
      undefined,
      TRUST_DECISIONS.DENY,
      TRUST_DECISIONS.ALLOW,
    ]);
  });

  test("approves nothing when the list before the write cannot be read", async () => {
    const write = await syncFor(
      {},
      { getViewFilePath: () => path.join(roots.home, "gone.json") }
    );

    await write({ trustedExternalRoots: [added] });

    assert.deepStrictEqual(decisions(), UNTOUCHED);
  });

  test("publishes the approval state after each write of the list, undo included", async () => {
    const write = await syncFor({});

    await write({ model: "other" });
    assert.strictEqual(published, 0);
    await write({ trustedExternalRoots: [added] });
    await write({ trustedExternalRoots: undefined }, true);
    await write({ trustedExternalRoots: [added] }, true);

    assert.strictEqual(published, 3);
  });
});
