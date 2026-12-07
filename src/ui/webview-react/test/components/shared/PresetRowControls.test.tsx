import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { PresetRowControls } from "@components/shared/PresetRowControls";
import { useSettingsStore } from "@store/settingsStore";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import {
  MESSAGE_TYPES,
  PRESET_ROW_SOURCES,
  SETTING_PATHS,
  SETTING_SCOPES,
} from "@root/types/DashboardConstants";
import type { WorktreePreset } from "@root/types/CtrlYokeTypes";

afterEach(() => {
  cleanup();
  useSettingsStore.getState().resetSettings();
});

describe("worktree preset row controls", () => {
  it.each([SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE])(
    "saves to the %s scope after a fresh settings load",
    (scope) => {
      const postMessage = vi.fn();
      (
        window.vscodeApi as unknown as { postMessage: typeof postMessage }
      ).postMessage = postMessage;
      const mine: WorktreePreset = { mode: "named", branch: "mine" };
      const full = {
        settings: CTRLYOKE_SETTINGS_DEFAULTS,
        sources: {},
        isMultiRoot: false,
        worktreePresetsByScope: {
          user: { userExisting: mine },
          workspace: { workspaceExisting: mine },
        },
      } as NonNullable<
        ReturnType<typeof useSettingsStore.getState>["fullGlobalSettings"]
      >;
      useSettingsStore.setState({
        fullGlobalSettings: full,
        globalSettingsReadOnly: false,
      });
      render(
        <PresetRowControls<WorktreePreset>
          row={{
            name: "mine",
            preset: mine,
            source: PRESET_ROW_SOURCES.WORKFLOW_ONLY,
            included: true,
            differs: false,
          }}
          library={{
            settingsPath: SETTING_PATHS.WORKTREE_PRESETS,
            perScope: (settings) => settings.worktreePresetsByScope,
            scopeAriaLabel: (name) => `Library scope for ${name}`,
          }}
          onReset={() => {}}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Save to library" }));
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST,
      });
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      act(() => useSettingsStore.setState({ fullGlobalSettings: { ...full } }));
      if (scope === SETTING_SCOPES.WORKSPACE) {
        fireEvent.click(
          screen.getByRole("button", { name: "Library scope for mine" })
        );
        fireEvent.click(
          within(screen.getByRole("listbox")).getByRole("button", {
            name: "Workspace",
          })
        );
      }
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: SETTING_PATHS.WORKTREE_PRESETS,
        scope,
        value: {
          [scope === SETTING_SCOPES.USER
            ? "userExisting"
            : "workspaceExisting"]: mine,
          mine,
        },
      });
    }
  );
});
