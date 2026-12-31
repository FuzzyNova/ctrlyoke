import {
  act,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalSettingsDrawer } from "@components/layout/GlobalSettingsDrawer";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { searchSettingsCatalog } from "@components/settings/settingsSearch";
import { ALL_TABS } from "@components/settings/settingsTabs";
import { SETTINGS_CATALOG } from "@components/settings/settingsCatalog";
import {
  GLOBAL_SETTINGS_TABS,
  HARNESS_IDS,
  MESSAGE_TYPES,
  SETTING_PATHS,
} from "@root/types/DashboardConstants";

const fullSettings: FullGlobalSettings = {
  settings: CTRLYOKE_SETTINGS_DEFAULTS,
  sources: {},
  isMultiRoot: false,
};

describe("GlobalSettingsDrawer", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      fullGlobalSettings: fullSettings,
      globalSettingsReadOnly: false,
    });
    useUiStore.setState({
      globalSettingsOpen: true,
      globalSettingsActiveTab: "statusline",
    });
  });

  it("renders the shared User and Workspace scope options beside settings tabs", () => {
    render(<GlobalSettingsDrawer />);

    expect(
      screen.getByRole("button", { name: "Stats & Usage" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Status Line" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "User" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "Workspace" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(
      screen.getByRole("group", { name: "Settings scope" })
    ).toHaveAttribute(
      "title",
      "Choose which layer's values to see and edit. New items go to User."
    );
    expect(screen.getByRole("button", { name: "Workspace" })).toHaveAttribute(
      "title",
      "Show and edit Workspace values; new items go to Workspace"
    );
    expect(screen.getByText("Statusline Tracking")).toBeInTheDocument();
  });

  it("renders the About tab before the settings have loaded", () => {
    useSettingsStore.setState({ fullGlobalSettings: null });
    useUiStore.setState({ globalSettingsActiveTab: "about" });

    render(<GlobalSettingsDrawer />);

    expect(
      screen.getByRole("heading", { level: 2, name: "About" })
    ).toBeInTheDocument();
    expect(screen.getByText("Loading version details…")).toBeInTheDocument();
    expect(screen.queryByText("Loading settings…")).toBeNull();
  });

  it("offers only the user scope when the workspace settings file is the user file", () => {
    useSettingsStore.setState({
      fullGlobalSettings: {
        ...fullSettings,
        workspaceLayerSharedWithUser: true,
      },
    });

    render(<GlobalSettingsDrawer />);

    expect(screen.queryByRole("button", { name: "Workspace" })).toBeNull();
    expect(screen.getByText("User (home directory)")).toBeInTheDocument();
  });

  it("draws the Templates tab with the From template Lucide glyph", () => {
    render(<GlobalSettingsDrawer />);

    const tab = screen.getByRole("button", { name: "Templates" });
    expect(tab.querySelector("svg.lucide-notepad-text-dashed")).not.toBeNull();
    expect(tab.querySelector(".codicon")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "General" })
        .querySelector(".codicon-settings")
    ).not.toBeNull();
  });

  it.each([
    ["mcpmanager", "MCP Manager"],
    ["agentskillsmanager", "Agent & Skills Manager"],
  ])("lets the %s tab use the full settings content width", (tab, heading) => {
    useUiStore.setState({ globalSettingsActiveTab: tab });

    render(<GlobalSettingsDrawer />);

    const content = screen
      .getByRole("heading", { level: 2, name: heading })
      .closest("div.pt-2");

    expect(content).toHaveClass("max-w-none");
    expect(content).not.toHaveClass("max-w-2xl");
  });

  it.each([
    ["general", "General"],
    ["advanced", "Advanced"],
    ["mcpmanager", "MCP Manager"],
  ])("titles the %s tab with its tab label exactly once", (tab, title) => {
    useUiStore.setState({ globalSettingsActiveTab: tab });

    render(<GlobalSettingsDrawer />);

    expect(
      screen.getByRole("heading", { level: 2, name: title })
    ).toBeInTheDocument();
    expect(
      screen.queryAllByRole("heading", { level: 3, name: title })
    ).toHaveLength(0);
  });

  it("titles each Workflow Defaults page after its properties page", () => {
    useUiStore.setState({ globalSettingsActiveTab: "workflow" });

    render(<GlobalSettingsDrawer />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Harness Setup Defaults" })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    expect(
      screen.getByRole("heading", { level: 2, name: "Validation Defaults" })
    ).toBeInTheDocument();
    // Definitions holds your preset libraries, so it is not "... Defaults".
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    expect(
      screen.getByRole("heading", { level: 2, name: "Definitions" })
    ).toBeInTheDocument();
  });

  it.each(["pending", "denied"] as const)(
    "labels a withheld workspace value as %s and confirms before replacing it",
    (state) => {
      const postMessage = vi.mocked(window.vscodeApi!.postMessage);
      postMessage.mockClear();
      useSettingsStore.setState({
        fullGlobalSettings: {
          ...fullSettings,
          settingsByScope: { user: {}, workspace: {} },
        },
        withheldWorkspaceSettings: [
          { settingPath: SETTING_PATHS.DEFAULTS_PRE_CONDITION, state },
        ],
      });
      useUiStore.setState({ globalSettingsActiveTab: "workflow" });
      render(<GlobalSettingsDrawer />);
      fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
      fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
      expect(
        screen.getByText(
          `Workspace value ${state === "pending" ? "pending approval" : "denied"}`
        )
      ).toBeInTheDocument();
      const chooseCustom = () => {
        fireEvent.click(
          screen.getByRole("button", {
            name: /^Default Pre-Condition, property/,
          })
        );
        fireEvent.click(
          within(screen.getByRole("listbox")).getByRole("button", {
            name: /^Custom/,
          })
        );
      };
      chooseCustom();
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "This replaces the value committed in .ctrlyoke/settings.json. Replace it?"
      );
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING })
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING })
      );
      chooseCustom();
      fireEvent.click(screen.getByRole("button", { name: "Replace" }));
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: SETTING_PATHS.DEFAULTS_PRE_CONDITION,
        value: { script: "", onFail: "skipPrompt" },
        scope: "workspace",
        replaceWithheld: true,
      });
    }
  );

  it("disables settings controls when the settings file uses a newer format", () => {
    useSettingsStore.setState({ globalSettingsReadOnly: true });

    render(<GlobalSettingsDrawer />);

    expect(document.querySelector("fieldset")).toBeDisabled();
    expect(
      screen.getByText(
        "These settings use a newer format. Update ctrlyoke to edit them."
      )
    ).toBeInTheDocument();
  });

  it("saves only the User model pricing map when editing the User scope", () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    useSettingsStore.setState({
      fullGlobalSettings: {
        ...fullSettings,
        settings: {
          ...fullSettings.settings,
          modelPricing: {
            [HARNESS_IDS.CLAUDE_CLI]: {
              "workspace-only": { inputPerMTok: 90, outputPerMTok: 100 },
            },
          },
        },
        modelPricingByScope: {
          user: {
            [HARNESS_IDS.CLAUDE_CLI]: {
              "user-model": { inputPerMTok: 1, outputPerMTok: 2 },
            },
          },
          workspace: {
            [HARNESS_IDS.CLAUDE_CLI]: {
              "workspace-only": { inputPerMTok: 90, outputPerMTok: 100 },
            },
          },
        },
      },
    });
    useUiStore.setState({
      globalSettingsActiveTab: GLOBAL_SETTINGS_TABS.STATS,
    });

    render(<GlobalSettingsDrawer />);
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Input rate for user-model" }),
      { target: { value: "12" } }
    );
    fireEvent.blur(
      screen.getByRole("spinbutton", { name: "Input rate for user-model" })
    );

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
      path: "modelPricing",
      value: {
        [HARNESS_IDS.CLAUDE_CLI]: {
          "user-model": { inputPerMTok: 12, outputPerMTok: 2 },
        },
      },
      scope: "user",
    });
  });

  it("opens and closes search, clears its query, and shows match badges", () => {
    render(<GlobalSettingsDrawer />);
    const toggle = screen.getByRole("button", { name: "Search settings" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("textbox", { name: "Search settings" }), {
      target: { value: "max steps" },
    });

    expect(
      screen.getByRole("button", { name: "Execution, 2 matches" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "License, 0 matches" })
    ).toHaveClass("opacity-40");
    expect(screen.getByText("1/2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close search" }));
    expect(
      screen.queryByRole("textbox", { name: "Search settings" })
    ).toBeNull();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(
      screen.getByRole("textbox", { name: "Search settings" })
    ).toHaveValue("");
  });

  it("reopens with search closed and empty after the drawer closes", () => {
    render(<GlobalSettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: "Search settings" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search settings" }), {
      target: { value: "queue" },
    });
    act(() => useUiStore.setState({ globalSettingsOpen: false }));
    act(() => useUiStore.setState({ globalSettingsOpen: true }));

    expect(
      screen.queryByRole("textbox", { name: "Search settings" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Search settings" })
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("routes Ctrl+F to settings search and closes it before closing the drawer", () => {
    render(<GlobalSettingsDrawer />);

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = screen.getByRole("textbox", { name: "Search settings" });
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      screen.queryByRole("textbox", { name: "Search settings" })
    ).toBeNull();
    expect(useUiStore.getState().globalSettingsOpen).toBe(true);

    fireEvent.keyDown(screen.getByRole("button", { name: "Search settings" }), {
      key: "Escape",
    });
    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
  });

  it("closes the Set secret dialog without closing the settings drawer", () => {
    useUiStore.setState({ globalSettingsActiveTab: "secrets" });
    render(<GlobalSettingsDrawer />);

    fireEvent.click(screen.getByRole("button", { name: "Set secret" }));
    expect(
      screen.getByRole("dialog", { name: "Set secret" })
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Set secret" })).toBeNull();
    expect(useUiStore.getState().globalSettingsOpen).toBe(true);
  });

  it("opens a reveal request's tab and sub-page and scrolls only the content pane to its target", async () => {
    const TARGET_ID = "landmark:definitions.conditionPresets";
    // scrollIntoView would also scroll the drawer's overflow-hidden shells,
    // sliding the drawer under its own header.
    const scrollIntoView = vi.fn();
    const originalScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const el = this as HTMLElement;
        const top =
          el.dataset.settingsSearchId === TARGET_ID
            ? 500
            : el.hasAttribute("data-settings-content-scroll")
              ? 100
              : 0;
        return { top, bottom: top + 50 } as DOMRect;
      });
    try {
      render(<GlobalSettingsDrawer />);
      act(() =>
        useUiStore.getState().revealGlobalSetting({
          id: "landmark:definitions.conditionPresets",
          tab: GLOBAL_SETTINGS_TABS.WORKFLOW,
          page: "definitions",
        })
      );
      expect(screen.getByRole("tab", { name: /Definitions/ })).toHaveAttribute(
        "aria-selected",
        "true"
      );
      await waitFor(() =>
        expect(useUiStore.getState().globalSettingsRevealRequest).toBeNull()
      );
      expect(scrollIntoView).not.toHaveBeenCalled();
      const target = document.querySelector<HTMLElement>(
        `[data-settings-search-id="${TARGET_ID}"]`
      )!;
      const pane = target.closest<HTMLElement>(
        "[data-settings-content-scroll]"
      )!;
      // 500 - 100, less the 8px margin.
      expect(pane.scrollTop).toBe(392);
    } finally {
      Element.prototype.scrollIntoView = originalScroll;
      rect.mockRestore();
    }
  });

  it("opens the step presets card on Definitions when the catalog entry is revealed", () => {
    render(<GlobalSettingsDrawer />);
    act(() =>
      useUiStore
        .getState()
        .revealGlobalSetting(
          SETTINGS_CATALOG["landmark:definitions.stepPresets"]
        )
    );
    expect(screen.getByRole("tab", { name: /Definitions/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(screen.getByTestId("step-presets-section")).toBeTruthy();
  });

  it("falls back to General when the saved settings tab no longer exists", () => {
    // The removed top-level Step Presets tab.
    useUiStore.setState({ globalSettingsActiveTab: "steppresets" });
    render(<GlobalSettingsDrawer />);
    expect(
      screen.getByRole("heading", { level: 2, name: "General" })
    ).toBeInTheDocument();
    expect(screen.queryByTestId("step-presets-section")).toBeNull();
    expect(screen.queryByRole("button", { name: "Step Presets" })).toBeNull();
  });

  it("moves a search match to its Workflow Defaults tab and sub-page", () => {
    render(<GlobalSettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: "Search settings" }));
    const input = screen.getByRole("textbox", { name: "Search settings" });
    fireEvent.change(input, {
      target: { value: "defaults.toolPermissions.mode" },
    });

    expect(
      screen.getByRole("button", { name: "Workflow Defaults, 1 matches" })
    ).toHaveClass("bg-list-active-bg");
    expect(screen.getByRole("tab", { name: /Permissions/ })).toHaveAttribute(
      "aria-selected",
      "true"
    );
  });

  it("keeps search navigation on a tab with matches and wraps backward", () => {
    useUiStore.setState({
      globalSettingsActiveTab: GLOBAL_SETTINGS_TABS.EXECUTION,
    });
    render(<GlobalSettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: "Search settings" }));
    const input = screen.getByRole("textbox", { name: "Search settings" });
    fireEvent.change(input, { target: { value: "max steps" } });
    expect(
      screen.getByRole("button", { name: "Execution, 2 matches" })
    ).toHaveClass("bg-list-active-bg");

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(screen.getByText("2/2")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "zzqxxx nohitword" } });
    expect(
      screen.getByText("No settings match “zzqxxx nohitword”")
    ).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "license activation" } });
    expect(
      screen.getByRole("button", { name: "License, 2 matches" })
    ).toHaveClass("bg-list-active-bg");
  });

  it("advances from the last match on one tab to the next tab with matches", () => {
    useUiStore.setState({
      globalSettingsActiveTab: GLOBAL_SETTINGS_TABS.EXECUTION,
    });
    render(<GlobalSettingsDrawer />);
    fireEvent.click(screen.getByRole("button", { name: "Search settings" }));
    const input = screen.getByRole("textbox", { name: "Search settings" });
    fireEvent.change(input, { target: { value: "max" } });

    const matches = searchSettingsCatalog("max", { devEnabled: false }).matches;
    const queueMatches = matches.filter(
      (entry) => entry.tab === GLOBAL_SETTINGS_TABS.EXECUTION
    );
    const lastQueueIndex = matches.findIndex(
      (entry) => entry.id === queueMatches[queueMatches.length - 1]?.id
    );
    const expectedNextTab = matches[(lastQueueIndex + 1) % matches.length].tab;

    for (let i = 0; i < queueMatches.length; i += 1) {
      fireEvent.keyDown(input, { key: "Enter" });
    }

    expect(useUiStore.getState().globalSettingsActiveTab).toBe(expectedNextTab);
    const expectedLabel = ALL_TABS.find(
      (tab) => tab.id === expectedNextTab
    )?.label;
    expect(
      screen.getByRole("button", { name: new RegExp(`^${expectedLabel},`) })
    ).toHaveClass("bg-list-active-bg");
  });
  describe("scope layers", () => {
    const layered: FullGlobalSettings = {
      settings: {
        ...CTRLYOKE_SETTINGS_DEFAULTS,
        server: { ...CTRLYOKE_SETTINGS_DEFAULTS.server, autoStart: false },
      },
      sources: { "server.autoStart": "workspace" },
      isMultiRoot: false,
      settingsByScope: {
        user: { server: { autoStart: true } },
        workspace: { server: { autoStart: false } },
      },
    };

    beforeEach(() => {
      useSettingsStore.setState({ fullGlobalSettings: layered });
      useUiStore.setState({
        globalSettingsActiveTab: GLOBAL_SETTINGS_TABS.SERVER,
      });
    });

    const autoStart = () =>
      screen.getByRole("checkbox", { name: /server\.autoStart/ });

    it("shows the user's own value on the User tab even though the workspace overrides it", () => {
      render(<GlobalSettingsDrawer />);

      expect(autoStart()).toBeChecked();
      expect(
        screen.getByRole("button", { name: "Reset Auto Start" })
      ).toBeEnabled();

      fireEvent.click(screen.getByRole("button", { name: "Workspace" }));
      expect(autoStart()).not.toBeChecked();
    });

    it("switches to the other layer from the also-set hint without toggling the checkbox", () => {
      render(<GlobalSettingsDrawer />);

      fireEvent.click(
        screen.getByRole("button", { name: "also set in workspace" })
      );

      expect(screen.getByRole("button", { name: "Workspace" })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(autoStart()).not.toBeChecked();
      expect(
        screen.getByRole("button", { name: "also set in user" })
      ).toBeInTheDocument();
    });
  });
});
