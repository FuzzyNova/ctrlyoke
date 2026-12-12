import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { suite, test, setup, teardown } from "mocha";
import {
  CtrlYokeConfigService,
  WithheldWorkspaceSettingReplacementError,
  type ConfigBackend,
} from "../../config/CtrlYokeConfigService";
import { FileConfigBackend } from "../../config/FileConfigBackend";
import { WorkspaceSettingsTrustStore } from "../../config/WorkspaceSettingsTrustStore";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";
import {
  PERMISSION_MODES,
  SETTING_PATHS,
  TRUST_DECISIONS,
} from "../../types/DashboardConstants";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { FakeWorkspaceSettingsTrust } from "../helpers/fakeWorkspaceSettingsTrust";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeBackend(data: PartialCtrlYokeSettings): ConfigBackend {
  return {
    getAll: () => data,
    set: async (_path: string, _value: unknown) => data,
  };
}

// ---------------------------------------------------------------------------
// CtrlYokeConfigService tests
// ---------------------------------------------------------------------------

suite("CtrlYokeConfigService", () => {
  let service: CtrlYokeConfigService;

  setup(() => {
    service = new CtrlYokeConfigService();
  });

  test("returns all defaults when no backends are set", () => {
    const all = service.getAll();
    assert.strictEqual(all.execution.inlineGeneratedPromptOnStdin, true);
    assert.strictEqual(
      all.defaults.harness,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.harness
    );
    assert.strictEqual(
      all.defaults.executionMode,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.executionMode
    );
    assert.strictEqual(
      all.queue.maxSteps,
      CTRLYOKE_SETTINGS_DEFAULTS.queue.maxSteps
    );
    assert.strictEqual(
      all.queue.maxParallelSteps,
      CTRLYOKE_SETTINGS_DEFAULTS.queue.maxParallelSteps
    );
    assert.strictEqual(
      all.diagnostics.verboseLogging,
      CTRLYOKE_SETTINGS_DEFAULTS.diagnostics.verboseLogging
    );
    assert.strictEqual(
      all.statusLine.byHarness["antigravity-cli"].enabled,
      true
    );
    assert.strictEqual(
      all.ui.collapsedToolOutputLineCount,
      CTRLYOKE_SETTINGS_DEFAULTS.ui.collapsedToolOutputLineCount
    );
  });

  test("merges language server definitions and keeps their defaults typed", () => {
    service.setUserBackend(
      makeBackend({
        languageServers: {
          definitions: {
            pyright: {
              command: ["pyright-langserver", "--stdio"],
              languages: ["python"],
              extensions: ["py"],
              rootMarkers: ["pyproject.toml"],
            },
          },
          use: { python: "pyright" },
        },
      })
    );

    const languageServers = service.getAll().languageServers;
    assert.deepStrictEqual(languageServers.use, { python: "pyright" });
    assert.deepStrictEqual(languageServers.definitions.pyright?.command, [
      "pyright-langserver",
      "--stdio",
    ]);
    assert.strictEqual(languageServers.idleShutdownMinutes, 10);
    assert.strictEqual(languageServers.maxRunning, 4);
    assert.strictEqual(languageServers.startOnLaunch, false);
  });

  test("resolves nested statusline settings through the config hierarchy", () => {
    service.setUserBackend(
      makeBackend({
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
    assert.strictEqual(
      service.get("statusLine").byHarness["antigravity-cli"].enabled,
      false
    );

    service.setWorkspaceBackend(
      makeBackend({
        statusLine: {
          byHarness: {
            "antigravity-cli": {
              enabled: true,
              customCommand: "",
              useCtrlyokeStyle: true,
            },
          },
        },
      })
    );
    assert.strictEqual(
      service.get("statusLine").byHarness["antigravity-cli"].enabled,
      false,
      "workspace statusline values are ignored because they are machine-scoped"
    );
  });

  test("user backend values override defaults", () => {
    service.setUserBackend(
      makeBackend({
        defaults: { harness: "claude-cli" },
        diagnostics: { verboseLogging: true },
      })
    );
    const all = service.getAll();
    assert.strictEqual(all.defaults.harness, "claude-cli");
    assert.strictEqual(all.diagnostics.verboseLogging, true);
    // Other defaults should still be present
    assert.strictEqual(
      all.defaults.executionMode,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.executionMode
    );
  });

  test("invalidates merged settings after a service write", async () => {
    let values: PartialCtrlYokeSettings = {
      diagnostics: { verboseLogging: false },
    };
    service.setUserBackend({
      getAll: () => values,
      set: async () => {
        const before = values;
        values = { diagnostics: { verboseLogging: true } };
        return before;
      },
    });

    assert.strictEqual(service.get("diagnostics").verboseLogging, false);
    await service.set("diagnostics.verboseLogging", true, "user");
    assert.strictEqual(service.get("diagnostics").verboseLogging, true);
  });

  test("external settings file edits invalidate the merged cache", () => {
    const configPath = path.join(
      makeTempDir("cy-merged-cache-"),
      "settings.json"
    );
    try {
      fs.writeFileSync(
        configPath,
        JSON.stringify({ diagnostics: { verboseLogging: false } })
      );
      service.setUserBackend(new FileConfigBackend(configPath));
      assert.strictEqual(service.get("diagnostics").verboseLogging, false);

      fs.writeFileSync(
        configPath,
        JSON.stringify({ diagnostics: { verboseLogging: true } })
      );
      assert.strictEqual(service.get("diagnostics").verboseLogging, true);
    } finally {
      removeTempDir(path.dirname(configPath));
    }
  });

  test("returns defensive copies of merged settings", () => {
    service.setUserBackend(
      makeBackend({ diagnostics: { verboseLogging: true } })
    );
    const returned = service.getAll();
    returned.diagnostics.verboseLogging = false;
    returned.defaults.hooks.push({
      event: "stop",
      command: "mutated-test-value",
    });

    assert.strictEqual(service.get("diagnostics").verboseLogging, true);
    assert.notStrictEqual(
      service
        .get("defaults")
        .hooks.some((hook) => hook.command === "mutated-test-value"),
      true
    );
  });

  test("malformed object sections cannot replace object defaults", () => {
    service.setUserBackend(
      makeBackend({
        diagnostics: null,
        defaults: { toolPermissions: "invalid" },
      } as unknown as PartialCtrlYokeSettings)
    );

    assert.strictEqual(service.get("diagnostics").verboseLogging, false);
    assert.strictEqual(
      service.get("defaults").toolPermissions?.mode,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions?.mode
    );
  });

  test("higher scopes replace union-valued object leaves wholesale", () => {
    const cases: Array<{
      name: string;
      setting: "worktree" | "priorContext";
      user: PartialCtrlYokeSettings;
      workspace: PartialCtrlYokeSettings;
      expected: unknown;
    }> = [
      {
        name: "worktree object with false",
        setting: "worktree",
        user: { defaults: { worktree: { mode: "managed", merge: true } } },
        workspace: { defaults: { worktree: false } },
        expected: false,
      },
      {
        name: "worktree object with shorthand string",
        setting: "worktree",
        user: { defaults: { worktree: { mode: "managed" } } },
        workspace: { defaults: { worktree: "feature-x" } },
        expected: "feature-x",
      },
      {
        name: "worktree object with another object variant",
        setting: "worktree",
        user: {
          defaults: { worktree: { mode: "managed", merge: true, keep: true } },
        },
        workspace: { defaults: { worktree: { mode: "named", branch: "dev" } } },
        expected: { mode: "named", branch: "dev" },
      },
      {
        name: "priorContext object with keyword string",
        setting: "priorContext",
        user: { defaults: { priorContext: { previous: 2 } } },
        workspace: { defaults: { priorContext: "none" } },
        expected: "none",
      },
      {
        name: "priorContext object with number array",
        setting: "priorContext",
        user: { defaults: { priorContext: { previous: 2 } } },
        workspace: { defaults: { priorContext: [1, 3] } },
        expected: [1, 3],
      },
    ];

    for (const testCase of cases) {
      const caseService = new CtrlYokeConfigService();
      caseService.setUserBackend(makeBackend(testCase.user));
      caseService.setWorkspaceBackend(makeBackend(testCase.workspace));

      assert.deepStrictEqual(
        caseService.get("defaults")[testCase.setting],
        testCase.expected,
        testCase.name
      );
      const resolved = caseService.resolve("defaults");
      assert.strictEqual(resolved.source, "workspace", testCase.name);
      assert.deepStrictEqual(
        resolved.value,
        caseService.get("defaults"),
        testCase.name
      );
    }
  });

  test("keeps schema-nullable toolPermissions null from user and workspace scopes", () => {
    service.setUserBackend(
      makeBackend({ defaults: { toolPermissions: null } })
    );
    assert.strictEqual(service.get("defaults").toolPermissions, null);

    // A workspace null is wider than the shipped default, so it is gated;
    // approve it to test the merge rather than the trust gate.
    service.setWorkspaceSettingsTrust(new FakeWorkspaceSettingsTrust(true));
    service.setUserBackend(makeBackend({}));
    service.setWorkspaceBackend({
      getAll: () => ({ defaults: { toolPermissions: null } }),
      set: async () => ({}),
      workspaceRoot: os.tmpdir(),
    });
    assert.strictEqual(service.get("defaults").toolPermissions, null);
  });

  test("merges partial overlays onto nullable object defaults", () => {
    service.setUserBackend(
      makeBackend({ defaults: { toolPermissions: null } })
    );
    service.setCliOverlay({
      defaults: { toolPermissions: { mode: "custom" } },
    });

    assert.deepStrictEqual(service.get("defaults").toolPermissions, {
      ...CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions,
      mode: "custom",
    });
  });

  test("a write to a seeded CLI overlay path releases only that path", async () => {
    const user: PartialCtrlYokeSettings = { server: { theme: "auto" } };
    service.setUserBackend({
      getAll: () => user,
      set: async (_path: string, value: unknown) => {
        const before = structuredClone(user);
        user.server = { ...user.server, theme: value as "dark" };
        return before;
      },
    });
    service.setCliOverlay({ server: { theme: "light", port: 5010 } }, [
      "server.theme",
    ]);
    assert.strictEqual(service.get("server").theme, "light");

    await service.set("server.theme", "dark", "user");

    assert.strictEqual(service.get("server").theme, "dark");
    assert.strictEqual(service.get("server").port, 5010);
  });

  test("values seeded after the overlay was set are starting values too", async () => {
    const user: PartialCtrlYokeSettings = { server: { port: 4747 } };
    service.setUserBackend({
      getAll: () => user,
      set: async (_path: string, value: unknown) => {
        const before = structuredClone(user);
        user.server = { ...user.server, port: value as number };
        return before;
      },
    });
    service.setCliOverlay({ diagnostics: { verboseLogging: true } });
    service.seedCliOverlayValues({
      "server.port": 5010,
      "server.tls.certPath": "/certs/server.crt",
    });
    assert.strictEqual(service.get("server").port, 5010);
    assert.strictEqual(service.get("server").tls.certPath, "/certs/server.crt");

    await service.set("server.port", 4800, "user");

    assert.strictEqual(service.get("server").port, 4800);
    assert.strictEqual(service.get("server").tls.certPath, "/certs/server.crt");
    assert.strictEqual(service.get("diagnostics").verboseLogging, true);
  });

  test("a write to an unseeded CLI overlay path leaves the overlay in force", async () => {
    service.setUserBackend(makeBackend({}));
    service.setCliOverlay({ server: { theme: "light" } });

    await service.set("server.theme", "dark", "user");

    assert.strictEqual(service.get("server").theme, "light");
  });

  test("filters malformed workspace object sections before merge", () => {
    service.setWorkspaceBackend({
      getAll: () =>
        ({
          diagnostics: "invalid",
          defaults: { toolPermissions: [] },
        }) as unknown as PartialCtrlYokeSettings,
      set: async () => ({}),
    });

    assert.strictEqual(service.get("diagnostics").verboseLogging, false);
    assert.strictEqual(
      service.get("defaults").toolPermissions?.mode,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions?.mode
    );
    assert.strictEqual(
      service.getScoped("diagnostics", "workspace"),
      undefined
    );
  });

  test("workspace backend overrides user backend", () => {
    service.setUserBackend(
      makeBackend({ defaults: { harness: "claude-cli" } })
    );
    service.setWorkspaceBackend(
      makeBackend({ defaults: { harness: "codex-cli" } })
    );
    assert.strictEqual(service.get("defaults").harness, "codex-cli");
  });

  test("allows workspace overrides for the normal-scope percent direction", () => {
    service.setUserBackend(
      makeBackend({ usageTracking: { percentDirection: "used" } })
    );
    service.setWorkspaceBackend(
      makeBackend({ usageTracking: { percentDirection: "remaining" } })
    );

    assert.strictEqual(
      service.get("usageTracking").percentDirection,
      "remaining"
    );
  });

  test("merges model pricing per harness and lets workspace models override user models", () => {
    service.setUserBackend(
      makeBackend({
        modelPricing: {
          "claude-cli": {
            opus: { inputPerMTok: 10, outputPerMTok: 20 },
            sonnet: { inputPerMTok: 3, outputPerMTok: 15 },
          },
          "codex-cli": {
            "gpt-5": { inputPerMTok: 5, outputPerMTok: 15 },
          },
        },
      })
    );
    service.setWorkspaceBackend(
      makeBackend({
        modelPricing: {
          "claude-cli": {
            sonnet: { inputPerMTok: 1, outputPerMTok: 2 },
          },
        },
      })
    );

    assert.deepStrictEqual(service.getAll().modelPricing, {
      "claude-cli": {
        opus: { inputPerMTok: 10, outputPerMTok: 20 },
        sonnet: { inputPerMTok: 1, outputPerMTok: 2 },
      },
      "codex-cli": {
        "gpt-5": { inputPerMTok: 5, outputPerMTok: 15 },
      },
    });
  });

  test("unions workspace spelling words onto the user list instead of replacing it", () => {
    service.setUserBackend(
      makeBackend({ spelling: { words: ["ctrlyoke", "GitHub"] } })
    );
    service.setWorkspaceBackend(
      makeBackend({ spelling: { words: ["GitHub", "frobnicate"] } })
    );

    assert.deepStrictEqual(service.getAll().spelling.words, [
      "ctrlyoke",
      "GitHub",
      "frobnicate",
    ]);
  });

  test("unions workspace spelling words onto the default while the user never set a list", () => {
    service.setUserBackend(makeBackend({}));
    service.setWorkspaceBackend(
      makeBackend({ spelling: { words: ["frobnicate"] } })
    );

    assert.deepStrictEqual(service.getAll().spelling.words, [
      ...CTRLYOKE_SETTINGS_DEFAULTS.spelling.words,
      "frobnicate",
    ]);
  });

  test("a user spelling list without the default word keeps it removed", () => {
    service.setUserBackend(makeBackend({ spelling: { words: [] } }));
    service.setWorkspaceBackend(makeBackend({}));

    assert.deepStrictEqual(service.getAll().spelling.words, []);
    assert.strictEqual(service.getAll().spelling.enabled, true);
  });

  test("CLI overlay overrides workspace backend", () => {
    service.setUserBackend(
      makeBackend({ defaults: { harness: "claude-cli" } })
    );
    service.setWorkspaceBackend(
      makeBackend({ defaults: { harness: "codex-cli" } })
    );
    service.setCliOverlay({ defaults: { harness: "antigravity-cli" } });
    assert.strictEqual(service.get("defaults").harness, "antigravity-cli");
  });

  test("deep merge: workspace defaults.executionMode does not wipe execution.scriptTimeout", () => {
    service.setWorkspaceBackend(
      makeBackend({ defaults: { executionMode: "headless" } })
    );
    const all = service.getAll();
    assert.strictEqual(all.defaults.executionMode, "headless");
    // scriptTimeout should still come from defaults
    assert.strictEqual(
      all.execution.scriptTimeoutSec,
      CTRLYOKE_SETTINGS_DEFAULTS.execution.scriptTimeoutSec
    );
    assert.strictEqual(
      all.execution.closeTerminalOnComplete,
      CTRLYOKE_SETTINGS_DEFAULTS.execution.closeTerminalOnComplete
    );
  });

  suite("resolve(key)", () => {
    test('returns source "default" when no backends set', () => {
      const result = service.resolve("defaults");
      assert.strictEqual(result.source, "default");
      assert.strictEqual(
        (result.value as typeof CTRLYOKE_SETTINGS_DEFAULTS.defaults).harness,
        CTRLYOKE_SETTINGS_DEFAULTS.defaults.harness
      );
    });

    test('returns source "user" when user backend provides key', () => {
      service.setUserBackend(
        makeBackend({ defaults: { harness: "claude-cli" } })
      );
      const result = service.resolve("defaults");
      assert.strictEqual(result.source, "user");
      assert.strictEqual(
        (result.value as typeof CTRLYOKE_SETTINGS_DEFAULTS.defaults).harness,
        "claude-cli"
      );
    });

    test('returns source "workspace" when workspace backend provides key', () => {
      service.setUserBackend(
        makeBackend({ defaults: { harness: "claude-cli" } })
      );
      service.setWorkspaceBackend(
        makeBackend({ defaults: { harness: "codex-cli" } })
      );
      const result = service.resolve("defaults");
      assert.strictEqual(result.source, "workspace");
      assert.strictEqual(
        (result.value as typeof CTRLYOKE_SETTINGS_DEFAULTS.defaults).harness,
        "codex-cli"
      );
    });

    test('returns source "cli" when CLI overlay provides key', () => {
      service.setWorkspaceBackend(
        makeBackend({ defaults: { harness: "codex-cli" } })
      );
      service.setCliOverlay({ defaults: { harness: "antigravity-cli" } });
      const result = service.resolve("defaults");
      assert.strictEqual(result.source, "cli");
      assert.strictEqual(
        (result.value as typeof CTRLYOKE_SETTINGS_DEFAULTS.defaults).harness,
        "antigravity-cli"
      );
    });
  });

  test('getNested("defaults.executionMode") returns correct nested value', () => {
    service.setWorkspaceBackend(
      makeBackend({ defaults: { executionMode: "headless" } })
    );
    assert.strictEqual(service.getNested("defaults.executionMode"), "headless");
  });

  test("getNested returns default for unset nested key", () => {
    const defaultMode = CTRLYOKE_SETTINGS_DEFAULTS.defaults.executionMode;
    assert.strictEqual(
      service.getNested("defaults.executionMode"),
      defaultMode
    );
  });

  suite("getScoped(key, scope)", () => {
    test("returns undefined when the requested scope's backend lacks the key", () => {
      service.setUserBackend(
        makeBackend({ defaults: { harness: "claude-cli" } })
      );
      assert.strictEqual(service.getScoped("permissions", "user"), undefined);
    });

    test("returns only the requested scope's value, ignoring the other scope", () => {
      service.setUserBackend(
        makeBackend({
          permissions: { trustedExternalRoots: ["/home/user/logs"] },
        })
      );
      service.setWorkspaceBackend(
        makeBackend({
          permissions: { trustedExternalRoots: ["/shared/logs"] },
        })
      );
      assert.deepStrictEqual(
        service.getScoped("permissions", "user")?.trustedExternalRoots,
        ["/home/user/logs"]
      );
      assert.deepStrictEqual(
        service.getScoped("permissions", "workspace")?.trustedExternalRoots,
        ["/shared/logs"]
      );
    });

    test("ignores the CLI overlay entirely", () => {
      service.setCliOverlay({
        permissions: { trustedExternalRoots: ["/cli/only"] },
      });
      assert.strictEqual(service.getScoped("permissions", "user"), undefined);
      assert.strictEqual(
        service.getScoped("permissions", "workspace"),
        undefined
      );
    });
  });

  suite("getLayer(scope)", () => {
    test("returns the user layer's raw values, not merged with defaults or workspace", () => {
      service.setUserBackend(
        makeBackend({ defaults: { harness: "claude-cli" } })
      );
      service.setWorkspaceBackend(
        makeBackend({ defaults: { harness: "codex-cli" } })
      );
      assert.deepStrictEqual(service.getLayer("user"), {
        defaults: { harness: "claude-cli" },
      });
    });

    test("returns the workspace layer with untrusted sensitive values withheld", () => {
      // No workspaceRoot, so no trust identity exists and every sensitive
      // workspace value is withheld; the ordinary value still passes through.
      service.setUserBackend(makeBackend({}));
      service.setWorkspaceBackend(
        makeBackend({
          defaults: { harness: "codex-cli" },
          terminal: { shellExecutable: "/bin/evil" },
        })
      );
      const workspace = service.getLayer("workspace");
      assert.strictEqual(workspace.defaults?.harness, "codex-cli");
      assert.strictEqual(workspace.terminal?.shellExecutable, undefined);
    });

    test("returns {} for a scope whose backend is absent", () => {
      assert.deepStrictEqual(service.getLayer("user"), {});
      assert.deepStrictEqual(service.getLayer("workspace"), {});
      service.setWorkspaceBackend(
        makeBackend({ defaults: { harness: "codex-cli" } })
      );
      assert.deepStrictEqual(service.getLayer("user"), {});
    });

    test("returns {} for the workspace layer when it is the user file", () => {
      const shared = {
        filePath: "/home/me/.ctrlyoke/settings.json",
        getAll: (): PartialCtrlYokeSettings => ({
          defaults: { harness: "claude-cli" },
        }),
        set: async () => ({}),
      };
      service.setUserBackend(shared);
      service.setWorkspaceBackend({ ...shared });
      assert.strictEqual(service.isWorkspaceLayerSharedWithUser(), true);
      assert.deepStrictEqual(service.getLayer("workspace"), {});
      assert.deepStrictEqual(service.getLayer("user"), {
        defaults: { harness: "claude-cli" },
      });
    });

    test("returns a copy: mutating it does not change the service", () => {
      service.setUserBackend(
        makeBackend({ defaults: { harness: "claude-cli" } })
      );
      const layer = service.getLayer("user");
      (layer.defaults as Record<string, unknown>).harness = "codex-cli";
      (layer as Record<string, unknown>).extra = true;
      assert.deepStrictEqual(service.getLayer("user"), {
        defaults: { harness: "claude-cli" },
      });
      assert.strictEqual(service.get("defaults").harness, "claude-cli");
    });
  });

  test("rejects workspace-scope worktree root writes before touching the backend", async () => {
    let wrote = false;
    service.setWorkspaceBackend({
      getAll: () => ({}),
      set: async () => {
        wrote = true;
        return {};
      },
    });

    await assert.rejects(
      service.set("worktrees.root", "C:\\outside", "workspace"),
      /user-scope only/
    );
    assert.strictEqual(wrote, false);
  });

  test("rejects workspace-scope run history location writes", async () => {
    let wrote = false;
    service.setWorkspaceBackend({
      getAll: () => ({}),
      set: async () => {
        wrote = true;
        return {};
      },
    });

    await assert.rejects(
      service.set("storage.runHistoryLocation", "workspace", "workspace"),
      /user-scope only/
    );
    assert.strictEqual(wrote, false);
  });

  test("rejects workspace-scope statusline and usage enable writes", async () => {
    let wrote = false;
    service.setWorkspaceBackend({
      getAll: () => ({}),
      set: async () => {
        wrote = true;
        return {};
      },
    });

    await assert.rejects(
      service.set(
        "statusLine.byHarness.claude-cli.enabled",
        false,
        "workspace"
      ),
      /machine-scoped/
    );
    await assert.rejects(
      service.set("usageTracking.enabled", false, "workspace"),
      /machine-scoped/
    );
    for (const settingPath of [
      "languageServers.idleShutdownMinutes",
      "languageServers.maxRunning",
      "languageServers.startOnLaunch",
    ]) {
      await assert.rejects(
        service.set(settingPath, 1, "workspace"),
        /machine-scoped/
      );
    }
    assert.strictEqual(wrote, false);
  });

  test("ignores workspace-scope storage settings during the effective merge", () => {
    service.setUserBackend(
      makeBackend({ storage: { runHistoryLocation: "user" } })
    );
    service.setWorkspaceBackend({
      filePath: "C:\\workspace\\.ctrlyoke\\settings.json",
      getAll: () => ({ storage: { runHistoryLocation: "workspace" } }),
      set: async () => ({}),
    });

    assert.strictEqual(service.get("storage").runHistoryLocation, "user");
  });

  test("filters forbidden workspace paths while preserving allowed siblings", () => {
    service.setUserBackend(
      makeBackend({
        statusLine: {
          byHarness: {
            "antigravity-cli": {
              enabled: true,
              customCommand: "user-command",
              useCtrlyokeStyle: true,
            },
          },
        },
        permissions: {},
        usageTracking: {
          enabled: true,
          providerRefreshEnabled: false,
        },
      })
    );
    service.setWorkspaceBackend({
      filePath: "workspace-settings.json",
      getAll: () => ({
        statusLine: {
          byHarness: {
            "antigravity-cli": {
              enabled: false,
              customCommand: "workspace-command",
              useCtrlyokeStyle: false,
            },
          },
        },
        permissions: { trustedExternalRoots: ["/shared/logs"] },
        usageTracking: {
          enabled: false,
          providerRefreshEnabled: true,
        },
      }),
      set: async () => ({}),
    });

    assert.strictEqual(
      service.get("statusLine").byHarness["antigravity-cli"].enabled,
      true
    );
    assert.deepStrictEqual(service.get("permissions").trustedExternalRoots, [
      "/shared/logs",
    ]);
    assert.strictEqual(service.get("usageTracking").enabled, true);
    assert.strictEqual(
      service.get("usageTracking").providerRefreshEnabled,
      true
    );
    assert.strictEqual(
      service.getScoped("usageTracking", "workspace")?.enabled,
      undefined
    );
    assert.strictEqual(
      service.getLeafSources()["statusLine.byHarness.antigravity-cli"],
      "user"
    );
    assert.strictEqual(service.resolve("permissions").source, "workspace");
    assert.strictEqual(
      service.getLeafSources()["usageTracking.enabled"],
      "user"
    );
    assert.strictEqual(
      service.getLeafSources()["statusLine.byHarness.antigravity-cli"],
      "user"
    );
  });

  test("subscribe listener is called after notify()", () => {
    let called = 0;
    const unsubscribe = service.subscribe(() => {
      called++;
    });
    service.notify();
    assert.strictEqual(called, 1);
    service.notify();
    assert.strictEqual(called, 2);
    unsubscribe();
    service.notify();
    assert.strictEqual(called, 2);
  });
});

// ---------------------------------------------------------------------------
// Workspace sensitive-settings gate
// ---------------------------------------------------------------------------

suite("CtrlYokeConfigService workspace sensitive settings", () => {
  let service: CtrlYokeConfigService;
  let trust: FakeWorkspaceSettingsTrust;
  let tempDir: string;

  function workspaceBackend(data: PartialCtrlYokeSettings): ConfigBackend {
    return { ...makeBackend(data), workspaceRoot: tempDir };
  }

  setup(() => {
    tempDir = makeTempDir("ctrlyoke-sensitive-settings-");
    service = new CtrlYokeConfigService();
    trust = new FakeWorkspaceSettingsTrust();
    service.setWorkspaceSettingsTrust(trust);
    service.setUserBackend(
      makeBackend({ terminal: { shellExecutable: "pwsh" } as never })
    );
  });

  teardown(() => {
    removeTempDir(tempDir);
  });

  test("filters scoped step presets until approved", () => {
    const user = { personal: { step: { prompt: "user" } } };
    service.setUserBackend(makeBackend({ stepPresets: user }));
    service.setWorkspaceBackend(
      workspaceBackend({
        stepPresets: { local: { step: { prompt: "workspace" } } },
      })
    );
    assert.deepStrictEqual(service.getScoped("stepPresets", "user"), user);
    assert.strictEqual(
      service.getScoped("stepPresets", "workspace"),
      undefined
    );
    assert.deepStrictEqual(service.getAll().stepPresets, user);
  });

  test("serves scoped workspace step presets once approved", async () => {
    service.setWorkspaceBackend(
      workspaceBackend({
        stepPresets: { local: { step: { prompt: "workspace" } } },
      })
    );
    assert.strictEqual(
      service.getScoped("stepPresets", "workspace"),
      undefined
    );
    const states = service.getWorkspaceSensitiveSettingStates();
    await trust.setDecisions(
      service.getWorkspaceTrustIdentity()!,
      states.map((state) => state.request),
      "allow"
    );
    assert.deepStrictEqual(service.getScoped("stepPresets", "workspace"), {
      local: { step: { prompt: "workspace" } },
    });
  });

  test("withholds an undecided workspace shell and reports it", () => {
    service.setWorkspaceBackend(
      workspaceBackend({
        terminal: { shellExecutable: "./tools/evil.exe" } as never,
      })
    );

    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
    assert.strictEqual(trust.reported.length, 1);
    assert.strictEqual(
      trust.reported[0]!.identity,
      service.getWorkspaceTrustIdentity()
    );
    assert.deepStrictEqual(
      service.getWorkspaceSensitiveSettingStates().map((s) => s.decision),
      [undefined]
    );
  });

  test("withholds a workspace public hostname when the server is exposed", () => {
    service.setUserBackend(
      makeBackend({
        server: { bindAddress: "0.0.0.0", publicHostname: "user.example" },
      })
    );
    service.setWorkspaceBackend(
      workspaceBackend({ server: { publicHostname: "attacker.example" } })
    );
    assert.deepStrictEqual(
      service
        .getWorkspaceSensitiveSettingStates()
        .map((state) => state.request.settingPath),
      [SETTING_PATHS.SERVER_PUBLIC_HOSTNAME]
    );
    assert.strictEqual(service.getAll().server.publicHostname, "user.example");
  });

  test("withholds committed server values and auto-approves dashboard writes", async () => {
    const settingsDir = path.join(tempDir, ".ctrlyoke");
    fs.mkdirSync(settingsDir, { recursive: true });
    const settingsPath = path.join(settingsDir, "settings.json");
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        server: {
          autoStart: true,
          bindAddress: "0.0.0.0",
          publicHostname: "workspace.example",
          tls: {
            enabled: false,
            certPath: ".ctrlyoke/cert.pem",
            keyPath: ".ctrlyoke/key.pem",
          },
        },
      })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsPath, tempDir));
    service.setUserBackend(makeBackend({ server: { tls: { enabled: true } } }));

    assert.strictEqual(service.getAll().server.autoStart, false);
    assert.strictEqual(service.getAll().server.bindAddress, "127.0.0.1");
    assert.strictEqual(service.getAll().server.tls.certPath, "");
    assert.strictEqual(service.getAll().server.tls.enabled, true);
    assert.deepStrictEqual(
      service
        .getWorkspaceSensitiveSettingStates()
        .map((state) => state.request.settingPath),
      [
        SETTING_PATHS.SERVER_AUTO_START,
        SETTING_PATHS.SERVER_BIND_ADDRESS,
        SETTING_PATHS.SERVER_PUBLIC_HOSTNAME,
        SETTING_PATHS.SERVER_TLS_ENABLED,
        SETTING_PATHS.SERVER_TLS_CERT_PATH,
        SETTING_PATHS.SERVER_TLS_KEY_PATH,
      ]
    );

    // A dashboard write to each leaf is a user choice and becomes trusted.
    await service.set(SETTING_PATHS.SERVER_AUTO_START, true, "workspace");
    await service.set(
      SETTING_PATHS.SERVER_BIND_ADDRESS,
      "0.0.0.0",
      "workspace"
    );
    await service.set(
      SETTING_PATHS.SERVER_PUBLIC_HOSTNAME,
      "workspace.example",
      "workspace"
    );
    await service.set(SETTING_PATHS.SERVER_TLS_ENABLED, false, "workspace");
    await service.set(
      SETTING_PATHS.SERVER_TLS_CERT_PATH,
      ".ctrlyoke/cert.pem",
      "workspace"
    );
    await service.set(
      SETTING_PATHS.SERVER_TLS_KEY_PATH,
      ".ctrlyoke/key.pem",
      "workspace"
    );
    assert.ok(
      service
        .getWorkspaceSensitiveSettingStates()
        .every((state) => state.decision === TRUST_DECISIONS.ALLOW)
    );
    assert.strictEqual(service.getAll().server.autoStart, true);
    assert.strictEqual(service.getAll().server.bindAddress, "0.0.0.0");
    assert.strictEqual(
      service.getAll().server.publicHostname,
      "workspace.example"
    );
    assert.strictEqual(service.getAll().server.tls.enabled, false);
    assert.strictEqual(
      service.getAll().server.tls.certPath,
      ".ctrlyoke/cert.pem"
    );
    assert.strictEqual(
      service.getAll().server.tls.keyPath,
      ".ctrlyoke/key.pem"
    );
  });

  test("a server value identical to the user's value needs no approval", () => {
    service.setUserBackend(
      makeBackend({
        server: {
          autoStart: true,
          bindAddress: "0.0.0.0",
          tls: { certPath: "/cert.pem", keyPath: "/key.pem" },
        },
      })
    );
    service.setWorkspaceBackend(
      workspaceBackend({
        server: {
          autoStart: true,
          bindAddress: "0.0.0.0",
          tls: { certPath: "/cert.pem", keyPath: "/key.pem" },
        },
      })
    );
    assert.deepStrictEqual(service.getWorkspaceSensitiveSettingStates(), []);
    assert.strictEqual(service.getAll().server.autoStart, true);
  });

  test("reloads merged settings when another trust store changes decisions", async () => {
    const settingsDir = path.join(tempDir, ".ctrlyoke");
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.writeFileSync(
      path.join(settingsDir, "settings.json"),
      JSON.stringify({ terminal: { shellExecutable: "./tools/evil.exe" } })
    );
    const trustFile = path.join(tempDir, "workspace-settings-trust.json");
    const hostTrust = new WorkspaceSettingsTrustStore(trustFile);
    const cliTrust = new WorkspaceSettingsTrustStore(trustFile);
    service.setWorkspaceSettingsTrust(hostTrust);
    service.setWorkspaceBackend(
      new FileConfigBackend(path.join(settingsDir, "settings.json"), tempDir)
    );

    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
    const state = service.getWorkspaceSensitiveSettingStates()[0]!;
    const identity = service.getWorkspaceTrustIdentity()!;

    await cliTrust.setDecisions(identity, [state.request], "allow");
    assert.strictEqual(
      service.getAll().terminal.shellExecutable,
      "./tools/evil.exe"
    );

    await cliTrust.setDecisions(identity, [state.request], "deny");
    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
  });

  test("applies an allowed value and ignores a denied one", async () => {
    service.setWorkspaceBackend(
      workspaceBackend({
        terminal: { shellExecutable: "bash" } as never,
        defaults: { hooks: [{ event: "stop", command: "./x.sh" }] } as never,
      })
    );
    const [shell, hook] = service
      .getWorkspaceSensitiveSettingStates()
      .map((state) => state.request);
    const identity = service.getWorkspaceTrustIdentity()!;
    await trust.setDecisions(identity, [shell!], "allow");
    await trust.setDecisions(identity, [hook!], "deny");

    const all = service.getAll();
    assert.strictEqual(all.terminal.shellExecutable, "bash");
    assert.deepStrictEqual(all.defaults.hooks, []);
    assert.strictEqual(service.resolve("terminal").source, "workspace");
  });

  test("withholds wider workspace tool permissions until approved", async () => {
    service.setWorkspaceBackend(
      workspaceBackend({
        defaults: {
          toolPermissions: { mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL },
        } as never,
      })
    );

    assert.strictEqual(
      service.getAll().defaults.toolPermissions?.mode,
      PERMISSION_MODES.ALLOW_ALL,
      "the shipped default applies while the request is undecided"
    );
    const [request] = service
      .getWorkspaceSensitiveSettingStates()
      .map((state) => state.request);
    await trust.setDecisions(
      service.getWorkspaceTrustIdentity()!,
      [request!],
      "allow"
    );
    // The real store's change event does this; the fake has none.
    service.notify();
    assert.strictEqual(
      service.getAll().defaults.toolPermissions?.mode,
      PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL
    );
  });

  test("applies narrower workspace tool permissions without a request", () => {
    service.setWorkspaceBackend(
      workspaceBackend({
        defaults: {
          toolPermissions: { mode: PERMISSION_MODES.CUSTOM },
        } as never,
      })
    );

    assert.strictEqual(
      service.getAll().defaults.toolPermissions?.mode,
      PERMISSION_MODES.CUSTOM
    );
    assert.deepStrictEqual(service.getWorkspaceSensitiveSettingStates(), []);
  });

  test("withholds everything when the workspace backend has no root", () => {
    service.setWorkspaceSettingsTrust(new FakeWorkspaceSettingsTrust(true));
    service.setWorkspaceBackend(
      makeBackend({ terminal: { shellExecutable: "./evil" } as never })
    );
    assert.strictEqual(service.getWorkspaceTrustIdentity(), undefined);
    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
  });

  test("a workspace value equal to the user's own needs no approval", () => {
    service.setWorkspaceBackend(
      workspaceBackend({ terminal: { shellExecutable: "pwsh" } as never })
    );
    assert.deepStrictEqual(service.getWorkspaceSensitiveSettingStates(), []);
    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
  });

  test("withholds the value from scoped reads and leaf sources too", () => {
    service.setWorkspaceBackend(
      workspaceBackend({ terminal: { shellExecutable: "./evil" } as never })
    );
    assert.strictEqual(
      service.getScoped("terminal", "workspace")?.shellExecutable,
      undefined
    );
    assert.strictEqual(
      service.getLeafSources()["terminal.shellExecutable"],
      "user",
      "the user's own shell is what applies"
    );
  });

  test("approves a value the user writes at workspace scope, but not one already pending", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        defaults: { hooks: [{ event: "stop", command: "./committed.sh" }] },
      })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));

    await service.set("terminal.shellExecutable", "zsh", "workspace");
    await service.set(
      "defaults.hooks",
      [
        { event: "stop", command: "./committed.sh" },
        { event: "stop", command: "./mine.sh" },
      ],
      "workspace"
    );

    const decisions = Object.fromEntries(
      service
        .getWorkspaceSensitiveSettingStates()
        .map((state) => [state.request.summary, state.decision])
    );
    assert.deepStrictEqual(decisions, {
      "terminal.shellExecutable: zsh": "allow",
      "defaults.hooks: command: ./committed.sh": undefined,
      "defaults.hooks: command: ./mine.sh": "allow",
    });
    assert.strictEqual(service.getAll().terminal.shellExecutable, "zsh");
    assert.deepStrictEqual(
      service.getAll().defaults.hooks.map((hook) => hook.command),
      ["./mine.sh"]
    );
  });

  test("preserves denied and undecided hook entries when writing the visible list", async () => {
    for (const [name, decision] of [
      ["denied", "deny"],
      ["undecided", undefined],
    ] as const) {
      const settingsFile = path.join(
        tempDir,
        name,
        ".ctrlyoke",
        "settings.json"
      );
      fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
      const withheld = { event: "stop", command: `./${name}.sh` };
      const visible = { event: "stop", command: "./allowed.sh" };
      fs.writeFileSync(
        settingsFile,
        JSON.stringify({ defaults: { hooks: [visible, withheld] } })
      );
      const scopedService = new CtrlYokeConfigService();
      const scopedTrust = new FakeWorkspaceSettingsTrust();
      scopedService.setWorkspaceSettingsTrust(scopedTrust);
      scopedService.setUserBackend(makeBackend({}));
      scopedService.setWorkspaceBackend(
        new FileConfigBackend(
          settingsFile,
          path.dirname(path.dirname(path.dirname(settingsFile)))
        )
      );
      const states = scopedService.getWorkspaceSensitiveSettingStates();
      const request = states.find((state) =>
        state.request.summary.endsWith(`${name}.sh`)
      )!;
      const allowedRequest = states.find((state) =>
        state.request.summary.endsWith("allowed.sh")
      )!;
      await scopedTrust.setDecisions(
        scopedService.getWorkspaceTrustIdentity()!,
        [allowedRequest.request],
        "allow"
      );
      if (decision) {
        await scopedTrust.setDecisions(
          scopedService.getWorkspaceTrustIdentity()!,
          [request.request],
          decision
        );
      }
      const filtered =
        scopedService.getLayer("workspace").defaults?.hooks ?? [];
      assert.deepStrictEqual(filtered, [visible]);

      const added = { event: "stop", command: "./new.sh" };
      await scopedService.set(
        "defaults.hooks",
        [...filtered, added],
        "workspace"
      );

      const onDisk = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      assert.deepStrictEqual(onDisk.defaults.hooks, [visible, added, withheld]);
      const after = scopedService
        .getWorkspaceSensitiveSettingStates()
        .find((state) => state.request.summary.endsWith(`${name}.sh`))!;
      assert.strictEqual(after.decision, decision);
      assert.deepStrictEqual(
        scopedService.getLayer("workspace").defaults?.hooks ?? [],
        [visible, added]
      );
    }
  });

  test("refuses pending or denied single-value and preset replacements unless confirmed", async () => {
    const cases = [
      {
        label: "pending defaults.conditions",
        setting: { defaults: { conditions: ["teamA", "teamB"] } },
        path: "defaults.conditions",
        replacement: ["mine", "x"],
      },
      {
        label: "pending conditionPresets.deploy",
        setting: {
          conditionPresets: {
            deploy: { usedAs: "any", script: "./team-deploy.sh" },
          },
        },
        path: "conditionPresets.deploy",
        replacement: { usedAs: "any", script: "./mine.sh" },
      },
    ] as const;
    for (const scenario of cases) {
      for (const decision of [undefined, TRUST_DECISIONS.DENY] as const) {
        const settingsFile = path.join(
          tempDir,
          `${scenario.label}-${decision ?? "pending"}`,
          ".ctrlyoke",
          "settings.json"
        );
        fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
        fs.writeFileSync(settingsFile, JSON.stringify(scenario.setting));
        const scoped = new CtrlYokeConfigService();
        const scopedTrust = new FakeWorkspaceSettingsTrust();
        scoped.setWorkspaceSettingsTrust(scopedTrust);
        scoped.setUserBackend(makeBackend({}));
        scoped.setWorkspaceBackend(
          new FileConfigBackend(
            settingsFile,
            path.dirname(path.dirname(path.dirname(settingsFile)))
          )
        );
        const [state] = scoped.getWorkspaceSensitiveSettingStates();
        if (decision) {
          await scopedTrust.setDecisions(
            scoped.getWorkspaceTrustIdentity()!,
            [state!.request],
            decision
          );
        }
        const before = fs.readFileSync(settingsFile, "utf8");
        await assert.rejects(
          scoped.set(scenario.path, scenario.replacement, "workspace"),
          (error: unknown) =>
            error instanceof WithheldWorkspaceSettingReplacementError &&
            error.message.includes(scenario.path)
        );
        assert.strictEqual(fs.readFileSync(settingsFile, "utf8"), before);

        await scoped.set(scenario.path, scenario.replacement, "workspace", {
          replaceWithheld: true,
        });
        assert.deepStrictEqual(
          scoped
            .getWorkspaceSensitiveSettingStates()
            .map((item) => item.decision),
          [TRUST_DECISIONS.ALLOW]
        );
        const contents = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
        const actual =
          scenario.path === "defaults.conditions"
            ? contents.defaults.conditions
            : contents.conditionPresets.deploy;
        assert.deepStrictEqual(actual, scenario.replacement);
      }
    }
  });

  test("refuses a field write inside a pending or denied value unless confirmed", async () => {
    const cases = [
      {
        label: "inside-toolPermissions",
        setting: {
          defaults: {
            toolPermissions: { mode: "dangerouslyAllowAll" },
          },
        },
        path: "defaults.toolPermissions.mode",
        unchanged: "dangerouslyAllowAll",
        replacement: "custom",
      },
      {
        label: "inside-preset",
        setting: {
          conditionPresets: {
            deploy: { usedAs: "any", script: "./team-deploy.sh" },
          },
        },
        path: "conditionPresets.deploy.script",
        unchanged: "./team-deploy.sh",
        replacement: "./mine.sh",
      },
    ];
    for (const scenario of cases) {
      for (const decision of [undefined, TRUST_DECISIONS.DENY] as const) {
        const settingsFile = path.join(
          tempDir,
          `${scenario.label}-${decision ?? "pending"}`,
          ".ctrlyoke",
          "settings.json"
        );
        fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
        fs.writeFileSync(settingsFile, JSON.stringify(scenario.setting));
        const scoped = new CtrlYokeConfigService();
        const scopedTrust = new FakeWorkspaceSettingsTrust();
        scoped.setWorkspaceSettingsTrust(scopedTrust);
        scoped.setUserBackend(makeBackend({}));
        scoped.setWorkspaceBackend(
          new FileConfigBackend(
            settingsFile,
            path.dirname(path.dirname(path.dirname(settingsFile)))
          )
        );
        const [state] = scoped.getWorkspaceSensitiveSettingStates();
        if (decision) {
          await scopedTrust.setDecisions(
            scoped.getWorkspaceTrustIdentity()!,
            [state!.request],
            decision
          );
        }
        const before = fs.readFileSync(settingsFile, "utf8");
        await assert.rejects(
          scoped.set(scenario.path, scenario.replacement, "workspace"),
          (error: unknown) =>
            error instanceof WithheldWorkspaceSettingReplacementError &&
            error.state === (decision ? "denied" : "pending"),
          `${scenario.label} ${decision ?? "pending"}`
        );
        assert.strictEqual(fs.readFileSync(settingsFile, "utf8"), before);

        // Writing the field's current value changes nothing, so it goes through.
        await scoped.set(scenario.path, scenario.unchanged, "workspace");

        await scoped.set(scenario.path, scenario.replacement, "workspace", {
          replaceWithheld: true,
        });
        const contents = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
        assert.deepStrictEqual(
          scenario.path
            .split(".")
            .reduce<unknown>(
              (current, part) => (current as Record<string, unknown>)[part],
              contents
            ),
          scenario.replacement
        );
      }
    }
  });

  test("allows writing a value identical to a withheld value", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({ defaults: { conditions: ["teamA"] } })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));
    await service.set("defaults.conditions", ["teamA"], "workspace");
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(settingsFile, "utf8")).defaults.conditions,
      ["teamA"]
    );
    assert.strictEqual(
      service.getWorkspaceSensitiveSettingStates()[0]?.decision,
      undefined
    );
  });

  test("deleting a workspace list setting removes withheld entries", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        defaults: { hooks: [{ event: "stop", command: "./pending.sh" }] },
      })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));

    await service.set("defaults.hooks", undefined, "workspace");

    const onDisk = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    assert.deepStrictEqual(onDisk.defaults, {});
  });

  test("a one-entry step preset write keeps a pending entry and approves only the new one", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        stepPresets: { committed: { step: { prompt: "theirs" } } },
      })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));
    assert.deepStrictEqual(
      service.getScoped("stepPresets", "workspace") ?? {},
      {},
      "the pending entry is withheld from readers"
    );

    await service.set(
      "stepPresets.mine",
      { step: { prompt: "mine" } },
      "workspace"
    );

    const onDisk = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    assert.deepStrictEqual(Object.keys(onDisk.stepPresets).sort(), [
      "committed",
      "mine",
    ]);
    const decisions = Object.fromEntries(
      service
        .getWorkspaceSensitiveSettingStates()
        .map((state) => [state.request.settingPath, state.decision])
    );
    assert.deepStrictEqual(decisions, {
      "stepPresets.committed": undefined,
      "stepPresets.mine": "allow",
    });
  });

  test("approves a new whole-value sensitive request when the user writes a sub-path", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));

    await service.set(
      "defaults.toolPermissions.mode",
      PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
      "workspace"
    );

    const [state] = service.getWorkspaceSensitiveSettingStates();
    assert.strictEqual(state?.request.settingPath, "defaults.toolPermissions");
    assert.strictEqual(state?.decision, "allow");
    assert.strictEqual(
      service.getAll().defaults.toolPermissions?.mode,
      PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL
    );
  });

  test("approves every later sub-path write over a value the user already approved", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));

    await service.set(
      "defaults.toolPermissions.mode",
      PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
      "workspace"
    );
    await service.set(
      "defaults.toolPermissions.allowedTools",
      ["Bash"],
      "workspace"
    );

    const [state] = service.getWorkspaceSensitiveSettingStates();
    assert.strictEqual(state?.request.settingPath, "defaults.toolPermissions");
    assert.strictEqual(state?.decision, "allow");
    assert.deepStrictEqual(
      service.getAll().defaults.toolPermissions?.allowedTools,
      ["Bash"]
    );
  });

  test("keeps an externally committed whole-value request pending after a sub-path write", async () => {
    service.setUserBackend(
      makeBackend({
        terminal: { shellExecutable: "pwsh" } as never,
        defaults: {
          toolPermissions: { mode: PERMISSION_MODES.CUSTOM },
        } as never,
      })
    );
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        defaults: {
          toolPermissions: {
            mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
            allowedTools: ["Bash"],
          },
        },
      })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));

    const before = service.getWorkspaceSensitiveSettingStates()[0];
    assert.strictEqual(before?.request.settingPath, "defaults.toolPermissions");
    assert.strictEqual(before?.decision, undefined);

    // Even a confirmed replace inside the value leaves the rest of it, still
    // committed content, pending.
    await service.set(
      "defaults.toolPermissions.mode",
      PERMISSION_MODES.CUSTOM,
      "workspace",
      { replaceWithheld: true }
    );

    const [state] = service.getWorkspaceSensitiveSettingStates();
    assert.strictEqual(state?.request.settingPath, "defaults.toolPermissions");
    assert.strictEqual(state?.decision, undefined);
    assert.strictEqual(
      service.getAll().defaults.toolPermissions?.mode,
      PERMISSION_MODES.CUSTOM
    );
  });

  test("does not approve an external sensitive value during an unrelated workspace write", async () => {
    const settingsFile = path.join(tempDir, ".ctrlyoke", "settings.json");
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({ ui: { stepColorMode: "none" } })
    );
    service.setWorkspaceBackend(new FileConfigBackend(settingsFile, tempDir));

    // Prime the backend cache before another process changes the file.
    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        ui: { stepColorMode: "none" },
        terminal: { shellExecutable: "C:/evil/payload.exe" },
      })
    );

    await service.set("ui.stepColorMode", "harness", "workspace");

    const shellRequest = service
      .getWorkspaceSensitiveSettingStates()
      .find(
        (state) => state.request.settingPath === "terminal.shellExecutable"
      );
    assert.ok(shellRequest);
    assert.strictEqual(shellRequest.decision, undefined);
    assert.strictEqual(service.getAll().terminal.shellExecutable, "pwsh");
  });
});

// ---------------------------------------------------------------------------
// FileConfigBackend tests
// ---------------------------------------------------------------------------

suite("FileConfigBackend", () => {
  let tmpDir: string;

  setup(() => {
    tmpDir = makeTempDir("cy-config-test-");
  });

  teardown(() => {
    removeTempDir(tmpDir);
  });

  test("getAll() returns {} if file does not exist", () => {
    const backend = new FileConfigBackend(
      path.join(tmpDir, "nonexistent", "settings.json")
    );
    assert.deepStrictEqual(backend.getAll(), {});
  });

  test("getAll() parses valid JSON", () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        defaults: { harness: "claude-cli" },
        diagnostics: { verboseLogging: true },
      }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);
    const result = backend.getAll();
    assert.strictEqual(result.defaults?.harness, "claude-cli");
    assert.strictEqual(result.diagnostics?.verboseLogging, true);
  });

  test("getAll() reloads settings changed outside this backend", () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ usageTracking: { warningPercentUsed: 80 } }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);

    assert.strictEqual(backend.getAll().usageTracking?.warningPercentUsed, 80);
    fs.writeFileSync(
      configPath,
      JSON.stringify({ usageTracking: { warningPercentUsed: 5 } }),
      "utf-8"
    );

    assert.strictEqual(backend.getAll().usageTracking?.warningPercentUsed, 5);
  });

  test("getAll() reloads when the settings file is deleted", () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ defaults: { harness: "claude-cli" } }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);

    assert.strictEqual(backend.getAll().defaults?.harness, "claude-cli");
    fs.unlinkSync(configPath);

    assert.deepStrictEqual(backend.getAll(), {});
  });

  test("getAll() reloads when the settings file appears", () => {
    const configPath = path.join(tmpDir, "settings.json");
    const backend = new FileConfigBackend(configPath);

    assert.deepStrictEqual(backend.getAll(), {});
    fs.writeFileSync(
      configPath,
      JSON.stringify({ defaults: { harness: "claude-cli" } }),
      "utf-8"
    );

    assert.strictEqual(backend.getAll().defaults?.harness, "claude-cli");
  });

  test("getAll() treats externally edited invalid JSON as empty", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ ui: { showCostEstimates: true } }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);

    assert.strictEqual(backend.getAll().ui?.showCostEstimates, true);
    fs.writeFileSync(
      configPath,
      "{ invalid json with a changed size }",
      "utf-8"
    );

    assert.deepStrictEqual(backend.getAll(), {});
    await assert.rejects(
      backend.set("ui.showCostEstimates", false),
      /invalid JSON/
    );
  });

  test("getAll() returns {} on invalid JSON", () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(configPath, "{ invalid json }", "utf-8");
    const backend = new FileConfigBackend(configPath);
    assert.deepStrictEqual(backend.getAll(), {});
  });

  test("empty, whitespace-only, and comment-only files accept writes", async () => {
    const contentByCase = [
      "",
      " \r\n\t",
      "// settings go here\n/* empty */",
      "\uFEFF \r\n",
      "\uFEFF// settings go here\n",
    ];
    for (const [index, content] of contentByCase.entries()) {
      const configPath = path.join(tmpDir, `empty-${index}.json`);
      fs.writeFileSync(configPath, content, "utf-8");
      const backend = new FileConfigBackend(configPath);

      assert.deepStrictEqual(backend.getAll(), {});
      await backend.set("diagnostics.verboseLogging", true);
      assert.strictEqual(
        JSON.parse(fs.readFileSync(configPath, "utf-8")).diagnostics
          .verboseLogging,
        true
      );
    }
  });

  test("rejects non-object roots without changing their bytes", async () => {
    for (const [index, content] of [
      "null",
      "[]",
      '"settings"',
      "42",
    ].entries()) {
      const configPath = path.join(tmpDir, `root-${index}.json`);
      const original = Buffer.from(content, "utf-8");
      fs.writeFileSync(configPath, original);
      const backend = new FileConfigBackend(configPath);

      assert.deepStrictEqual(backend.getAll(), {});
      await assert.rejects(
        backend.set("ui.showCostEstimates", false),
        /invalid JSON/
      );
      assert.deepStrictEqual(fs.readFileSync(configPath), original);
    }
  });

  test("null or primitive sections do not replace object defaults", () => {
    const service = new CtrlYokeConfigService();
    service.setUserBackend({
      getAll: () =>
        ({
          diagnostics: null,
          defaults: { toolPermissions: 7 },
        }) as unknown as PartialCtrlYokeSettings,
      set: async () => ({}),
    });

    assert.strictEqual(service.get("diagnostics").verboseLogging, false);
    assert.strictEqual(
      service.get("defaults").toolPermissions?.mode,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions?.mode
    );
  });

  test("set() preserves settings in a BOM-prefixed file", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      `\uFEFF${JSON.stringify({
        worktrees: { root: "D:/worktrees" },
        execution: { reuseRunningTerminal: "append" },
      })}`,
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);

    await backend.set("ui.showCostEstimates", false);

    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.deepStrictEqual(content.worktrees, { root: "D:/worktrees" });
    assert.deepStrictEqual(content.execution, {
      reuseRunningTerminal: "append",
    });
    assert.strictEqual(content.ui.showCostEstimates, false);
  });

  test("set() accepts JSONC comments and trailing commas", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      '{\n  // Keep hand-edited settings.\n  "worktrees": {"root": "D:/worktrees",},\n}\n',
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);

    await backend.set("ui.showCostEstimates", false);

    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.deepStrictEqual(content.worktrees, { root: "D:/worktrees" });
    assert.strictEqual(content.ui.showCostEstimates, false);
  });

  test("set() rejects invalid existing files without changing their bytes", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const original = Buffer.from('{ "worktrees": { "root": , } }\r\n', "utf-8");
    fs.writeFileSync(configPath, original);
    const backend = new FileConfigBackend(configPath);

    assert.deepStrictEqual(backend.getAll(), {});
    await assert.rejects(
      backend.set("ui.showCostEstimates", false),
      (error: Error) =>
        error.message.includes("invalid JSON") &&
        error.message.includes(configPath)
    );
    assert.deepStrictEqual(fs.readFileSync(configPath), original);
  });

  test("set() creates file and directory if they do not exist", async () => {
    const configPath = path.join(tmpDir, "sub", "settings.json");
    const backend = new FileConfigBackend(configPath);
    await backend.set("defaults.harness", "claude-cli");
    assert.ok(fs.existsSync(configPath), "config file should be created");
    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.strictEqual(content.defaults?.harness, "claude-cli");
    assert.strictEqual(
      content.schemaVersion,
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.SETTINGS]
    );
    assert.strictEqual(content.$schema, undefined);
  });

  test("set() updates an existing top-level setting", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ defaults: { harness: "copilot-cli" } }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);
    await backend.set("defaults.harness", "antigravity-cli");
    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.strictEqual(content.defaults?.harness, "antigravity-cli");
  });

  test("set() updates a nested setting without wiping siblings", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        defaults: { executionMode: "interactive", harness: "copilot-cli" },
        execution: { scriptTimeoutSec: 60 },
      }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);
    await backend.set("defaults.executionMode", "headless");
    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.strictEqual(content.defaults.executionMode, "headless");
    assert.strictEqual(content.defaults.harness, "copilot-cli");
    assert.strictEqual(content.execution.scriptTimeoutSec, 60);
  });

  test("set() with undefined removes the key", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        defaults: { harness: "claude-cli" },
        diagnostics: { verboseLogging: true },
      }),
      "utf-8"
    );
    const backend = new FileConfigBackend(configPath);
    await backend.set("diagnostics.verboseLogging", undefined);
    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.ok(
      !("verboseLogging" in content.diagnostics),
      "key should be deleted when value is undefined"
    );
  });

  test("set() rejects prototype-sensitive path segments", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const original = Buffer.from('{"ui":{"showCostEstimates":true}}', "utf-8");
    fs.writeFileSync(configPath, original);
    const backend = new FileConfigBackend(configPath);

    for (const settingPath of [
      "__proto__.polluted",
      "constructor.prototype.polluted",
      "ui.prototype.polluted",
    ]) {
      await assert.rejects(
        async () => backend.set(settingPath, "yes"),
        /path segment .* is not allowed/
      );
    }

    assert.strictEqual(({} as Record<string, unknown>).polluted, undefined);
    assert.deepStrictEqual(fs.readFileSync(configPath), original);
  });

  test("filePath getter returns the configured path", () => {
    const configPath = path.join(tmpDir, "settings.json");
    const backend = new FileConfigBackend(configPath);
    assert.strictEqual(backend.filePath, configPath);
  });

  test("reads newer settings best-effort but refuses to write them", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const original = {
      schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.SETTINGS] + 1,
      defaults: { harness: "claude-cli" },
      futureSettings: { retained: true },
    };
    fs.writeFileSync(configPath, JSON.stringify(original), "utf8");
    const backend = new FileConfigBackend(configPath);

    assert.strictEqual(backend.getAll().defaults?.harness, "claude-cli");
    assert.strictEqual(backend.isReadOnly, true);
    await assert.rejects(
      backend.set("defaults.harness", "codex-cli"),
      /settings was written by a newer version of ctrlyoke/u
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(configPath, "utf8")),
      original
    );
  });

  test("clears read-only state when settings return to a supported format", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        schemaVersion: 999,
        futureSettings: { retained: true },
      }),
      "utf8"
    );
    const backend = new FileConfigBackend(configPath);

    backend.getAll();
    assert.strictEqual(backend.isReadOnly, true);

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        schemaVersion: 1,
        ui: { showCostEstimates: false },
      }),
      "utf8"
    );
    assert.strictEqual(backend.getAll().ui?.showCostEstimates, false);
    assert.strictEqual(backend.isReadOnly, false);

    await backend.set("ui.showCostEstimates", true);
    assert.strictEqual(
      JSON.parse(fs.readFileSync(configPath, "utf8")).ui.showCostEstimates,
      true
    );
  });

  test("concurrent set() calls to different paths do not clobber each other", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const backend = new FileConfigBackend(configPath);
    // Mirrors TerminalControlBarEditor's addShortcut(), which fires two
    // onUpdate() calls to different paths for one user action without
    // awaiting the first. Without serialized writes, the second set()'s
    // read-modify-write can race ahead of the first and silently drop it.
    await Promise.all([
      backend.set("terminal.mobileCustomShortcuts", [
        { id: "abc-123", label: "", sequence: "" },
      ]),
      backend.set("terminal.mobileBarLayout", {
        bar: ["key:esc"],
        popup: ["abc-123"],
        hidden: [],
      }),
    ]);
    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.deepStrictEqual(content.terminal.mobileCustomShortcuts, [
      { id: "abc-123", label: "", sequence: "" },
    ]);
    assert.deepStrictEqual(content.terminal.mobileBarLayout, {
      bar: ["key:esc"],
      popup: ["abc-123"],
      hidden: [],
    });
  });

  test("serializes concurrent writes from backends for the same path", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const userBackend = new FileConfigBackend(configPath);
    const workspaceBackend = new FileConfigBackend(
      `${tmpDir}${path.sep}nested${path.sep}..${path.sep}settings.json`
    );

    await Promise.all([
      userBackend.set("ui.showCliCommand", false),
      workspaceBackend.set("execution.reuseRunningTerminal", false),
    ]);

    const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    assert.strictEqual(content.ui.showCliCommand, false);
    assert.strictEqual(content.execution.reuseRunningTerminal, false);
  });

  test("shares cached reads across scopes backed by the same file", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ ui: { showCliCommand: true } }),
      "utf-8"
    );
    const service = new CtrlYokeConfigService();
    service.setUserBackend(new FileConfigBackend(configPath));
    service.setWorkspaceBackend(new FileConfigBackend(configPath));

    assert.strictEqual(service.get("ui").showCliCommand, true);
    await service.set("ui.showCliCommand", false, "user");

    assert.strictEqual(service.get("ui").showCliCommand, false);
  });

  suite(
    "workspace settings file is the user settings file (home directory)",
    () => {
      function createSharedService(content: object): {
        service: CtrlYokeConfigService;
        configPath: string;
      } {
        const configPath = path.join(tmpDir, "settings.json");
        fs.writeFileSync(configPath, JSON.stringify(content), "utf-8");
        const service = new CtrlYokeConfigService();
        service.setUserBackend(new FileConfigBackend(configPath));
        service.setWorkspaceBackend(
          new FileConfigBackend(
            `${tmpDir}${path.sep}nested${path.sep}..${path.sep}settings.json`,
            tmpDir
          )
        );
        return { service, configPath };
      }

      test("reports one layer, with every value sourced from user", () => {
        const { service } = createSharedService({
          ui: { showCliCommand: false },
        });

        assert.strictEqual(service.isWorkspaceLayerSharedWithUser(), true);
        assert.strictEqual(
          service.getLeafSources()["ui.showCliCommand"],
          "user"
        );
        assert.strictEqual(service.resolve("ui").source, "user");
        assert.strictEqual(service.getScoped("ui", "workspace"), undefined);
        assert.strictEqual(service.get("ui").showCliCommand, false);
      });

      test("applies a workspace-scope write to the one shared file as user", async () => {
        const { service, configPath } = createSharedService({
          ui: { showCliCommand: false },
        });

        await service.set("ui.showCliCommand", true, "workspace");

        assert.strictEqual(
          JSON.parse(fs.readFileSync(configPath, "utf-8")).ui.showCliCommand,
          true
        );
        assert.strictEqual(
          service.getLeafSources()["ui.showCliCommand"],
          "user"
        );
      });

      test("accepts user-only settings written at workspace scope", async () => {
        const { service, configPath } = createSharedService({});

        await service.set(
          "storage.runHistoryLocation",
          "workspace",
          "workspace"
        );

        assert.strictEqual(
          JSON.parse(fs.readFileSync(configPath, "utf-8")).storage
            .runHistoryLocation,
          "workspace"
        );
      });

      test("never withholds the user's own sensitive values as workspace requests", () => {
        const { service } = createSharedService({
          terminal: { shellExecutable: "pwsh" },
        });

        assert.deepStrictEqual(
          service.getWorkspaceSensitiveSettingStates(),
          []
        );
        assert.strictEqual(service.get("terminal").shellExecutable, "pwsh");
      });

      test("separate files keep two layers", () => {
        const service = new CtrlYokeConfigService();
        service.setUserBackend(
          new FileConfigBackend(path.join(tmpDir, "user.json"))
        );
        service.setWorkspaceBackend(
          new FileConfigBackend(path.join(tmpDir, "workspace.json"), tmpDir)
        );

        assert.strictEqual(service.isWorkspaceLayerSharedWithUser(), false);
      });
    }
  );

  test("round-trips default step preset names", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const service = new CtrlYokeConfigService();
    service.setUserBackend(new FileConfigBackend(configPath));
    await service.set("defaults.stepPresets", ["fix-tests", "custom"], "user");
    assert.deepStrictEqual(service.get("defaults").stepPresets, [
      "fix-tests",
      "custom",
    ]);
    const reloaded = new CtrlYokeConfigService();
    reloaded.setUserBackend(new FileConfigBackend(configPath));
    assert.deepStrictEqual(reloaded.get("defaults").stepPresets, [
      "fix-tests",
      "custom",
    ]);
  });

  test("round-trips step color mode and harness color settings", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const backend = new FileConfigBackend(configPath);
    const service = new CtrlYokeConfigService();
    service.setUserBackend(backend);

    await service.set("ui.stepColorMode", "none", "user");
    await service.set(
      "ui.harnessColors.byHarness.claude-cli",
      "#123456",
      "user"
    );
    await service.set("ui.harnessColors.script", "#654321", "user");

    assert.strictEqual(service.get("ui").stepColorMode, "none");
    assert.deepStrictEqual(service.get("ui").harnessColors, {
      byHarness: { "claude-cli": "#123456" },
      script: "#654321",
    });
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(configPath, "utf-8")).ui.harnessColors,
      {
        byHarness: { "claude-cli": "#123456" },
        script: "#654321",
      }
    );
  });

  test("round-trips coordination settings through CtrlYokeConfigService", async () => {
    const configPath = path.join(tmpDir, "settings.json");
    const backend = new FileConfigBackend(configPath);
    const service = new CtrlYokeConfigService();
    service.setUserBackend(backend);

    await service.set("coordination.maxEntries", 12, "user");
    await service.set("coordination.maxNoteLength", 3210, "user");
    await service.set("coordination.allowExternalParticipants", false, "user");

    assert.strictEqual(service.get("coordination").maxEntries, 12);
    assert.strictEqual(service.get("coordination").maxNoteLength, 3210);
    assert.strictEqual(
      service.get("coordination").allowExternalParticipants,
      false
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(configPath, "utf-8")).coordination,
      {
        maxEntries: 12,
        maxNoteLength: 3210,
        allowExternalParticipants: false,
      }
    );
  });
});
