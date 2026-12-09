import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { SETTING_SCOPES } from "@root/types/DashboardConstants";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { SettingInputRow } from "@components/shared/SettingInputRow";
import { SettingToggleRow } from "@components/shared/SettingToggleRow";
import { SettingsLayerContext } from "@components/settings/SettingsLayerContext";

const full: FullGlobalSettings = {
  settings: CTRLYOKE_SETTINGS_DEFAULTS,
  sources: {},
  isMultiRoot: false,
  settingsByScope: {
    user: { server: { port: 4000, autoStart: true } },
    workspace: { server: { port: 5000 } },
  },
};

function withLayer(
  ui: React.ReactNode,
  activeScope: "user" | "workspace",
  setActiveScope = vi.fn()
) {
  return render(
    <SettingsLayerContext.Provider
      value={{ full, activeScope, setActiveScope }}
    >
      {ui}
    </SettingsLayerContext.Provider>
  );
}

describe("also-set-in hint", () => {
  it("shows on an input row when the other layer sets the key and switches scope on click", () => {
    const setActiveScope = vi.fn();
    withLayer(
      <SettingInputRow label="Port" path="server.port" id="p">
        <input id="p" />
      </SettingInputRow>,
      SETTING_SCOPES.USER,
      setActiveScope
    );
    fireEvent.click(
      screen.getByRole("button", { name: "also set in workspace" })
    );
    expect(setActiveScope).toHaveBeenCalledWith(SETTING_SCOPES.WORKSPACE);
  });

  it("names the user layer from the Workspace tab", () => {
    withLayer(
      <SettingInputRow label="Port" path="server.port" id="p">
        <input id="p" />
      </SettingInputRow>,
      SETTING_SCOPES.WORKSPACE
    );
    expect(
      screen.getByRole("button", { name: "also set in user" })
    ).toBeInTheDocument();
  });

  it("is absent when only the active layer sets the key", () => {
    withLayer(
      <SettingInputRow label="Auto Start" path="server.autoStart" id="a">
        <input id="a" />
      </SettingInputRow>,
      SETTING_SCOPES.USER
    );
    expect(screen.queryByText(/also set in/)).not.toBeInTheDocument();
  });

  it("does not toggle the checkbox when clicked inside the toggle row's label", () => {
    const onChange = vi.fn();
    const setActiveScope = vi.fn();
    withLayer(
      <SettingToggleRow
        label="Port flag"
        path="server.port"
        checked={false}
        onChange={onChange}
      />,
      SETTING_SCOPES.USER,
      setActiveScope
    );
    fireEvent.click(
      screen.getByRole("button", { name: "also set in workspace" })
    );
    expect(setActiveScope).toHaveBeenCalledWith(SETTING_SCOPES.WORKSPACE);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("renders nothing extra outside the provider", () => {
    render(
      <SettingInputRow label="Port" path="server.port" id="p">
        <input id="p" />
      </SettingInputRow>
    );
    expect(screen.queryByText(/also set in/)).not.toBeInTheDocument();
  });
});
