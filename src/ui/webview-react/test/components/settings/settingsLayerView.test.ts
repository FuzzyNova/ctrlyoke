import { describe, expect, it } from "vitest";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { PartialCtrlYokeSettings } from "@root/types/CtrlYokeSettings";
import { SETTING_SCOPES } from "@root/types/DashboardConstants";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { getSettingDefault } from "@root/utils/SettingsLayerMerge";
import {
  buildScopeSettingsView,
  findWithheldWorkspaceSetting,
  resolveSettingLayerState,
} from "@components/settings/settingsLayerView";
import type { WithheldWorkspaceSetting } from "@root/types/WebviewMessageTypes";

function makeFull(
  user: PartialCtrlYokeSettings,
  workspace: PartialCtrlYokeSettings,
  extra: Partial<FullGlobalSettings> = {}
): FullGlobalSettings {
  return {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: {},
    isMultiRoot: false,
    settingsByScope: { user, workspace },
    ...extra,
  };
}

const USER = SETTING_SCOPES.USER;
const WORKSPACE = SETTING_SCOPES.WORKSPACE;

describe("findWithheldWorkspaceSetting", () => {
  const toolPermissions: WithheldWorkspaceSetting = {
    settingPath: "defaults.toolPermissions",
    state: "pending",
  };
  const presets: WithheldWorkspaceSetting = {
    settingPath: "conditionPresets",
    state: "denied",
    entryNames: ["deploy"],
  };
  const withheld = [toolPermissions, presets];

  it("matches a withheld value, a field inside it, a parent of it, and a withheld preset entry or field", () => {
    for (const [path, expected] of [
      ["defaults.toolPermissions", toolPermissions],
      ["defaults.toolPermissions.mode", toolPermissions],
      ["defaults", toolPermissions],
      ["conditionPresets", presets],
      ["conditionPresets.deploy", presets],
      ["conditionPresets.deploy.script", presets],
    ] as const) {
      expect(findWithheldWorkspaceSetting(withheld, path)).toBe(expected);
    }
  });

  it("ignores siblings, other presets, and names that only share a prefix", () => {
    for (const path of [
      "defaults.toolPermissionsExtra",
      "defaults.sandbox",
      "conditionPresets.other",
      "conditionPresets.deployLater",
      "stepPresets",
    ]) {
      expect(findWithheldWorkspaceSetting(withheld, path)).toBeUndefined();
    }
  });

  it("labels a field inside a withheld value as withheld", () => {
    expect(
      resolveSettingLayerState(
        makeFull({}, {}),
        WORKSPACE,
        "defaults.toolPermissions.mode",
        withheld
      ).withheldState
    ).toBe("pending");
  });
});

describe("buildScopeSettingsView", () => {
  const full = makeFull(
    { server: { port: 4000, autoStart: true } },
    { server: { port: 5000 } }
  );

  it("shows the user's own value on the User tab even when the workspace overrides it", () => {
    const view = buildScopeSettingsView(full, USER);
    expect(view.settings.server.port).toBe(4000);
    expect(view.sources["server.port"]).toBe(USER);
    expect(view.sources["server"]).toBe(USER);
  });

  it("shows the merged value on the Workspace tab, with the workspace winning the source", () => {
    const view = buildScopeSettingsView(full, WORKSPACE);
    expect(view.settings.server.port).toBe(5000);
    expect(view.settings.server.autoStart).toBe(true);
    expect(view.sources["server.port"]).toBe(WORKSPACE);
    expect(view.sources["server.autoStart"]).toBe(USER);
  });

  it("applies active CLI overlay leaves over both scope views", () => {
    const overlaid = makeFull(
      { server: { port: 4000, bindAddress: "127.0.0.1" } },
      { server: { port: 5000 } },
      {
        settings: {
          ...CTRLYOKE_SETTINGS_DEFAULTS,
          server: {
            ...CTRLYOKE_SETTINGS_DEFAULTS.server,
            port: 9000,
            bindAddress: "0.0.0.0",
            tls: { ...CTRLYOKE_SETTINGS_DEFAULTS.server.tls, enabled: true },
          },
          diagnostics: {
            ...CTRLYOKE_SETTINGS_DEFAULTS.diagnostics,
            verboseLogging: true,
          },
        },
        cliOverlayPaths: [
          "server.port",
          "server.bindAddress",
          "server.tls.enabled",
          "diagnostics.verboseLogging",
        ],
      }
    );

    for (const scope of [USER, WORKSPACE]) {
      const view = buildScopeSettingsView(overlaid, scope);
      expect(view.settings.server.port).toBe(9000);
      expect(view.settings.server.bindAddress).toBe("0.0.0.0");
      expect(view.settings.server.tls.enabled).toBe(true);
      expect(view.settings.diagnostics.verboseLogging).toBe(true);
      expect(view.sources["server.port"]).toBe("cli");
      expect(view.sources["diagnostics.verboseLogging"]).toBe("cli");
    }
  });

  it("does not mutate built-in defaults while applying nested CLI overlays", () => {
    const defaultsBefore = structuredClone(CTRLYOKE_SETTINGS_DEFAULTS);
    const overlaid = makeFull(
      {},
      {},
      {
        settings: {
          ...CTRLYOKE_SETTINGS_DEFAULTS,
          server: {
            ...CTRLYOKE_SETTINGS_DEFAULTS.server,
            port: 9000,
            tls: { ...CTRLYOKE_SETTINGS_DEFAULTS.server.tls, enabled: true },
          },
          diagnostics: {
            ...CTRLYOKE_SETTINGS_DEFAULTS.diagnostics,
            verboseLogging: true,
          },
        },
        cliOverlayPaths: [
          "server.port",
          "server.tls.enabled",
          "diagnostics.verboseLogging",
        ],
      }
    );

    buildScopeSettingsView(overlaid, USER);

    expect(CTRLYOKE_SETTINGS_DEFAULTS).toEqual(defaultsBefore);
    expect(getSettingDefault("server.port")).toBe(defaultsBefore.server.port);
  });

  it("has no source for a key neither layer sets and keeps the default", () => {
    const view = buildScopeSettingsView(full, WORKSPACE);
    expect(view.sources["terminal.shellExecutable"]).toBeUndefined();
    expect(view.settings.terminal).toEqual(CTRLYOKE_SETTINGS_DEFAULTS.terminal);
  });

  it("does not let workspace-only keys leak into the User tab", () => {
    const only = makeFull({}, { server: { port: 5000 } });
    const view = buildScopeSettingsView(only, USER);
    expect(view.settings.server.port).toBe(
      CTRLYOKE_SETTINGS_DEFAULTS.server.port
    );
    expect(view.sources["server.port"]).toBeUndefined();
  });

  it("unions spelling words on the Workspace tab like the host does", () => {
    const spelling = makeFull(
      { spelling: { words: ["alpha"] } },
      { spelling: { words: ["beta"] } }
    );
    expect(
      buildScopeSettingsView(spelling, WORKSPACE).settings.spelling.words
    ).toEqual(["alpha", "beta"]);
    expect(
      buildScopeSettingsView(spelling, USER).settings.spelling.words
    ).toEqual(["alpha"]);
  });

  it("keeps preset libraries merged across both scopes", () => {
    const merged = {
      ...CTRLYOKE_SETTINGS_DEFAULTS,
      worktreePresets: {
        fromWorkspace:
          {} as FullGlobalSettings["settings"]["worktreePresets"][string],
      },
    } as FullGlobalSettings["settings"];
    const view = buildScopeSettingsView(
      makeFull({}, {}, { settings: merged }),
      USER
    );
    expect(view.settings.worktreePresets).toBe(merged.worktreePresets);
  });

  it("is the user view on the Workspace tab when the workspace file is the user file", () => {
    const shared = makeFull(
      { server: { port: 4000 } },
      {},
      { workspaceLayerSharedWithUser: true }
    );
    const view = buildScopeSettingsView(shared, WORKSPACE);
    expect(view.settings.server.port).toBe(4000);
    expect(view.sources["server.port"]).toBe(USER);
  });

  it("returns the input unchanged without settingsByScope", () => {
    const legacy: FullGlobalSettings = {
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: { "server.port": USER },
      isMultiRoot: false,
    };
    expect(buildScopeSettingsView(legacy, USER)).toBe(legacy);
  });
});

describe("resolveSettingLayerState", () => {
  it("reports a user-only key", () => {
    const full = makeFull({ server: { port: 4000 } }, {});
    expect(resolveSettingLayerState(full, USER, "server.port")).toMatchObject({
      hasOwnValue: true,
      ownValue: 4000,
      alsoSetIn: undefined,
    });
    expect(
      resolveSettingLayerState(full, WORKSPACE, "server.port")
    ).toMatchObject({
      hasOwnValue: false,
      hasLayerValue: false,
      inheritedFrom: "user",
      inheritedValue: 4000,
      // The inherited label already names the user layer.
      alsoSetIn: undefined,
    });
  });

  it("reports a workspace-only key, never inherited by the User tab", () => {
    const full = makeFull({}, { server: { port: 5000 } });
    expect(resolveSettingLayerState(full, USER, "server.port")).toMatchObject({
      hasOwnValue: false,
      inheritedFrom: "default",
      inheritedValue: CTRLYOKE_SETTINGS_DEFAULTS.server.port,
      alsoSetIn: WORKSPACE,
    });
    expect(
      resolveSettingLayerState(full, WORKSPACE, "server.port")
    ).toMatchObject({
      hasOwnValue: true,
      ownValue: 5000,
      alsoSetIn: undefined,
    });
  });

  it("reports a key both layers set", () => {
    const full = makeFull(
      { server: { port: 4000 } },
      { server: { port: 5000 } }
    );
    expect(resolveSettingLayerState(full, USER, "server.port")).toMatchObject({
      hasOwnValue: true,
      ownValue: 4000,
      alsoSetIn: WORKSPACE,
    });
    expect(
      resolveSettingLayerState(full, WORKSPACE, "server.port")
    ).toMatchObject({
      hasOwnValue: true,
      ownValue: 5000,
      inheritedFrom: "user",
      inheritedValue: 4000,
      alsoSetIn: USER,
    });
  });

  it("reports a key neither layer sets as inheriting the default", () => {
    const full = makeFull({}, {});
    for (const scope of [USER, WORKSPACE]) {
      expect(
        resolveSettingLayerState(full, scope, "server.port")
      ).toMatchObject({
        hasOwnValue: false,
        inheritedFrom: "default",
        inheritedValue: CTRLYOKE_SETTINGS_DEFAULTS.server.port,
        alsoSetIn: undefined,
      });
    }
  });

  it("reports an overlay-only key as a command-line value", () => {
    const full = makeFull(
      {},
      {},
      {
        settings: {
          ...CTRLYOKE_SETTINGS_DEFAULTS,
          server: { ...CTRLYOKE_SETTINGS_DEFAULTS.server, port: 9000 },
        },
        cliOverlayPaths: ["server.port"],
      }
    );
    expect(resolveSettingLayerState(full, USER, "server.port")).toMatchObject({
      hasOwnValue: true,
      hasLayerValue: false,
      ownValue: 9000,
      inheritedFrom: "command-line",
      inheritedValue: 9000,
    });
  });

  it("keeps an active file value resettable under a CLI overlay", () => {
    const full = makeFull(
      { server: { port: 4000 } },
      {},
      {
        settings: {
          ...CTRLYOKE_SETTINGS_DEFAULTS,
          server: { ...CTRLYOKE_SETTINGS_DEFAULTS.server, port: 9000 },
        },
        cliOverlayPaths: ["server.port"],
      }
    );
    expect(resolveSettingLayerState(full, USER, "server.port")).toMatchObject({
      hasOwnValue: true,
      hasLayerValue: true,
      ownValue: 9000,
      inheritedFrom: "command-line",
    });
  });

  it("handles nested object paths", () => {
    const full = makeFull({ server: { port: 4000 } }, {});
    expect(resolveSettingLayerState(full, USER, "server")).toMatchObject({
      hasOwnValue: true,
      ownValue: { port: 4000 },
    });
    expect(resolveSettingLayerState(full, WORKSPACE, "server")).toMatchObject({
      hasOwnValue: false,
      inheritedFrom: "user",
      alsoSetIn: undefined,
    });
  });

  it("reports no other scope when the workspace file is the user file", () => {
    const full = makeFull(
      { server: { port: 4000 } },
      {},
      { workspaceLayerSharedWithUser: true }
    );
    expect(
      resolveSettingLayerState(full, USER, "server.port").alsoSetIn
    ).toBeUndefined();
    expect(
      resolveSettingLayerState(full, WORKSPACE, "server.port")
    ).toMatchObject({ inheritedFrom: "default", alsoSetIn: undefined });
  });
});
