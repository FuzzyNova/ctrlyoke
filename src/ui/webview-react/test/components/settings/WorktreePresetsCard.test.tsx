import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorktreePresetsCard } from "@components/settings/defaults/WorktreePresetsCard";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { SETTING_PATHS, SETTING_SCOPES } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { SettingsLayerContext } from "@components/settings/SettingsLayerContext";
import { buildScopeSettingsView } from "@components/settings/settingsLayerView";

vi.mock("@hooks/useElementNarrow", () => ({
  useElementNarrow: () => [() => undefined, false],
}));
afterEach(cleanup);
const named = { mode: "named" as const, branch: "agent/docs" };
function setup(scope: SettingWriteScope = SETTING_SCOPES.USER) {
  const update = vi.fn();
  const settings: FullGlobalSettings = {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: { [SETTING_PATHS.WORKTREE_PRESETS]: scope },
    isMultiRoot: false,
    worktreePresetsByScope: {
      user: scope === SETTING_SCOPES.USER ? { docs: named } : { other: named },
      workspace:
        scope === SETTING_SCOPES.WORKSPACE ? { docs: named } : { other: named },
    },
    defaultWorktreePresetsByScope: {
      user: [],
      workspace: [],
      [scope]: ["gone"],
    },
  };
  render(
    <WorktreePresetsCard
      settings={settings}
      activeScope={scope}
      onUpdate={update}
      onReset={() => undefined}
    />
  );
  return update;
}
describe("worktree preset settings", () => {
  it("shows and preserves inherited workspace defaults on the first toggle", () => {
    const update = vi.fn();
    const full: FullGlobalSettings = {
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: {},
      isMultiRoot: false,
      settingsByScope: {
        user: {
          defaults: { worktreePresets: ["docs"] },
          worktreePresets: { docs: named, other: named },
        },
        workspace: {},
      },
      worktreePresetsByScope: {
        user: { docs: named },
        workspace: { other: named },
      },
      defaultWorktreePresetsByScope: { user: ["docs"], workspace: [] },
    };
    render(
      <SettingsLayerContext.Provider
        value={{ full, activeScope: "workspace", setActiveScope: vi.fn() }}
      >
        <WorktreePresetsCard
          settings={buildScopeSettingsView(full, "workspace")}
          activeScope="workspace"
          onUpdate={update}
          onReset={() => undefined}
        />
      </SettingsLayerContext.Provider>
    );
    expect(screen.getByLabelText("Add docs to new workflows")).toBeChecked();
    expect(
      screen.getByLabelText("Add docs to new workflows").parentElement
    ).toHaveClass("opacity-60");
    fireEvent.click(screen.getByLabelText("Add other to new workflows"));
    expect(update).toHaveBeenCalledWith(
      SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
      ["docs", "other"]
    );
  });
  it("resets visible library entries individually", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("Reset Worktree presets"));
    expect(update).toHaveBeenCalledWith(
      `${SETTING_PATHS.WORKTREE_PRESETS}.docs`,
      undefined
    );
    expect(update).toHaveBeenCalledTimes(1);
  });
  for (const scope of [
    SETTING_SCOPES.USER,
    SETTING_SCOPES.WORKSPACE,
  ] as const) {
    it(`edits only the ${scope} library and its defaults`, () => {
      const update = setup(scope);
      expect(
        screen
          .getAllByTestId(/^global-worktree-presets-row-/)
          .map((row) => row.dataset.testid)
      ).toEqual([
        "global-worktree-presets-row-isolated",
        "global-worktree-presets-row-merge-back",
        ...(scope === SETTING_SCOPES.USER
          ? [
              "global-worktree-presets-row-docs",
              "global-worktree-presets-row-other",
            ]
          : [
              "global-worktree-presets-row-other",
              "global-worktree-presets-row-docs",
            ]),
      ]);
      expect(screen.queryByLabelText("Delete preset isolated")).toBeNull();
      expect(screen.getByLabelText("Duplicate preset isolated")).toBeTruthy();
      expect(
        screen.getAllByText(/shares one worktree, even across workflows/).length
      ).toBeTruthy();
      fireEvent.change(screen.getByLabelText("New preset name"), {
        target: { value: "lane" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
      expect(update).toHaveBeenCalledWith(
        `${SETTING_PATHS.WORKTREE_PRESETS}.lane`,
        { mode: "managed" }
      );
      fireEvent.click(screen.getByLabelText("Add docs to new workflows"));
      expect(update).toHaveBeenCalledWith(
        SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
        ["gone", "docs"]
      );
      fireEvent.click(screen.getByLabelText("Remove unknown preset gone"));
      expect(update).toHaveBeenCalledWith(
        SETTING_PATHS.DEFAULTS_WORKTREE_PRESETS,
        []
      );
      fireEvent.click(screen.getByRole("button", { name: "docs preset" }));
      const name = screen.getByLabelText("Name");
      fireEvent.change(name, { target: { value: "renamed" } });
      fireEvent.blur(name);
      expect(update).toHaveBeenCalledWith(
        `${SETTING_PATHS.WORKTREE_PRESETS}.renamed`,
        named
      );
      expect(update).toHaveBeenCalledWith(
        `${SETTING_PATHS.WORKTREE_PRESETS}.docs`,
        undefined
      );
      fireEvent.click(screen.getByLabelText("Delete preset docs"));
      expect(update).toHaveBeenCalledWith(
        `${SETTING_PATHS.WORKTREE_PRESETS}.docs`,
        undefined
      );
    });
  }
  it("toggles mcp on a library row and keeps built-ins read-only", () => {
    const update = setup();
    fireEvent.click(screen.getByRole("button", { name: "docs preset" }));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for docs")
    );
    expect(update).toHaveBeenCalledWith(
      `${SETTING_PATHS.WORKTREE_PRESETS}.docs`,
      { ...named, mcp: false }
    );
    fireEvent.click(screen.getByRole("button", { name: "isolated preset" }));
    expect(
      screen.getByLabelText("Available to agents (MCP) for isolated")
    ).toBeDisabled();
    // An other-scope row is editable and writes to the scope that holds it.
    fireEvent.click(screen.getByRole("button", { name: "other preset" }));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for other")
    );
    expect(update).toHaveBeenLastCalledWith(
      `${SETTING_PATHS.WORKTREE_PRESETS}.other`,
      { ...named, mcp: false },
      SETTING_SCOPES.WORKSPACE
    );
  });

  it("marks a hidden library row without warning about use", () => {
    const update = vi.fn();
    render(
      <WorktreePresetsCard
        settings={{
          settings: CTRLYOKE_SETTINGS_DEFAULTS,
          sources: {},
          isMultiRoot: false,
          worktreePresetsByScope: {
            user: { docs: { ...named, mcp: false } },
            workspace: {},
          },
        }}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={update}
        onReset={() => undefined}
      />
    );
    expect(screen.getByText("Hidden from agents")).toBeTruthy();
    // The library has no steps to count, so it never shows the warning.
    expect(screen.queryByText(/Nothing uses this preset/)).toBeNull();
  });
});
