import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  type PartialCtrlYokeSettings,
} from "@root/types/CtrlYokeSettings";
import { HARNESS_IDS, SETTING_SCOPES } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { TerminalControlBarEditor } from "@components/settings/TerminalControlBarEditor";
import { DefaultsPermissionsPage } from "@components/settings/defaults/DefaultsPermissionsPage";
import { StatsUsageSection } from "@components/settings/stats/StatsUsageSection";
import { SettingsLayerContext } from "@components/settings/SettingsLayerContext";
import { buildScopeSettingsView } from "@components/settings/settingsLayerView";
import {
  LocalNumberInput,
  LocalTextInput,
} from "@components/shared/LocalInputs";
import { SettingInputRow } from "@components/shared/SettingInputRow";
import { SettingRowInheritanceBoundary } from "@components/shared/SettingRowInheritanceBoundary";
import {
  commitClearedField,
  type SettingRowInheritance,
} from "@components/shared/SettingRowInheritanceContext";
import { useHarnessUsageStore } from "@store/harnessUsageStore";
import { useWorkspaceStatsStore } from "@store/workspaceStatsStore";

const { USER, WORKSPACE } = SETTING_SCOPES;
const SHORTCUTS = "terminal.mobileCustomShortcuts";
const LAYOUT = "terminal.mobileBarLayout";

function makeFull(
  user: PartialCtrlYokeSettings,
  workspace: PartialCtrlYokeSettings = {}
): FullGlobalSettings {
  return {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: {},
    isMultiRoot: false,
    settingsByScope: { user, workspace },
  };
}

function inDrawer(
  full: FullGlobalSettings,
  scope: SettingWriteScope,
  children: (view: FullGlobalSettings) => React.ReactNode
) {
  const view = buildScopeSettingsView(full, scope);
  return render(
    <SettingsLayerContext.Provider
      value={{ full, activeScope: scope, setActiveScope: vi.fn() }}
    >
      {children(view)}
    </SettingsLayerContext.Provider>
  );
}

afterEach(cleanup);

function inheritance(
  overrides: Partial<SettingRowInheritance>
): SettingRowInheritance {
  return {
    text: "default: x",
    label: "default",
    inheriting: false,
    inheritedFrom: "default",
    inheritedEmpty: true,
    ...overrides,
  };
}

describe("commitClearedField", () => {
  it("does nothing when the row has no Reset, so the normal commit runs", () => {
    expect(commitClearedField(inheritance({}), "")).toBe(false);
  });

  it("deletes the key when the inherited value is empty", () => {
    const clear = vi.fn();
    expect(commitClearedField(inheritance({ clear }), "")).toBe(true);
    expect(clear).toHaveBeenCalledOnce();
  });

  it("keeps an explicit empty string when the inherited value is non-empty", () => {
    const clear = vi.fn();
    expect(
      commitClearedField(inheritance({ clear, inheritedEmpty: false }), "")
    ).toBe(false);
    expect(clear).not.toHaveBeenCalled();
  });

  it("number fields always delete", () => {
    const clear = vi.fn();
    expect(
      commitClearedField(
        inheritance({ clear, inheritedEmpty: false }),
        "",
        "number"
      )
    ).toBe(true);
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe("clearing a text field in the drawer", () => {
  function shellRow(
    view: FullGlobalSettings,
    scope: SettingWriteScope,
    onCommit: (v: string) => void,
    onReset: (p: string) => void
  ) {
    return (
      <SettingInputRow
        label="Shell"
        id="shell"
        path="terminal.shellExecutable"
        sources={view.sources}
        onReset={onReset}
        activeScope={scope}
      >
        <LocalTextInput
          id="shell"
          value={view.settings.terminal.shellExecutable}
          onCommit={onCommit}
        />
      </SettingInputRow>
    );
  }

  it("writes an empty string over a non-empty user value", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    const full = makeFull(
      { terminal: { shellExecutable: "/bin/zsh" } },
      { terminal: { shellExecutable: "/bin/fish" } }
    );
    inDrawer(full, WORKSPACE, (v) => shellRow(v, WORKSPACE, onCommit, onReset));
    const input = screen.getByLabelText(/^Shell/);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("");
    expect(onReset).not.toHaveBeenCalled();
  });

  it("deletes the key when the inherited value is empty", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    const full = makeFull({}, { terminal: { shellExecutable: "/bin/fish" } });
    inDrawer(full, WORKSPACE, (v) => shellRow(v, WORKSPACE, onCommit, onReset));
    const input = screen.getByLabelText(/^Shell/);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onReset).toHaveBeenCalledWith("terminal.shellExecutable");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits the empty value when the row has no Reset", () => {
    const onCommit = vi.fn();
    const full = makeFull({}, { terminal: { shellExecutable: "/bin/fish" } });
    inDrawer(full, WORKSPACE, (v) => (
      <SettingInputRow
        label="Shell"
        id="shell"
        path="terminal.shellExecutable"
        sources={v.sources}
        activeScope={WORKSPACE}
      >
        <LocalTextInput
          id="shell"
          value={v.settings.terminal.shellExecutable}
          onCommit={onCommit}
        />
      </SettingInputRow>
    ));
    const input = screen.getByLabelText(/^Shell/);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("");
  });

  it("number fields still delete the key on clear", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    const full = makeFull(
      { server: { port: 4000 } },
      { server: { port: 5000 } }
    );
    inDrawer(full, WORKSPACE, (v) => (
      <SettingInputRow
        label="Port"
        id="port"
        path="server.port"
        sources={v.sources}
        onReset={onReset}
        activeScope={WORKSPACE}
      >
        <LocalNumberInput
          id="port"
          value={v.settings.server.port}
          onCommit={onCommit}
        />
      </SettingInputRow>
    ));
    const input = screen.getByLabelText(/^Port/);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onReset).toHaveBeenCalledWith("server.port");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("shows command-line values as set and keeps active file values resettable", () => {
    const full = {
      ...makeFull({ server: { port: 4000 } }),
      settings: {
        ...CTRLYOKE_SETTINGS_DEFAULTS,
        server: { ...CTRLYOKE_SETTINGS_DEFAULTS.server, port: 9000 },
      },
      cliOverlayPaths: ["server.port"],
    } satisfies FullGlobalSettings;
    const onReset = vi.fn();
    inDrawer(full, USER, (view) => (
      <SettingInputRow
        label="Port"
        id="port"
        path="server.port"
        sources={view.sources}
        onReset={onReset}
        activeScope={USER}
      >
        <LocalNumberInput
          id="port"
          value={view.settings.server.port}
          onCommit={vi.fn()}
        />
      </SettingInputRow>
    ));
    expect(screen.getByLabelText(/^Port/)).toHaveValue(9000);
    expect(screen.queryByText("default")).not.toBeInTheDocument();
    const reset = screen.getByRole("button", { name: "Reset Port" });
    expect(reset).not.toBeDisabled();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledWith("server.port");
  });

  it("does not label an overlay-only value as an inherited default", () => {
    const full = {
      ...makeFull({}),
      settings: {
        ...CTRLYOKE_SETTINGS_DEFAULTS,
        server: { ...CTRLYOKE_SETTINGS_DEFAULTS.server, port: 9000 },
      },
      cliOverlayPaths: ["server.port"],
    } satisfies FullGlobalSettings;
    inDrawer(full, USER, (view) => (
      <SettingInputRow
        label="Port"
        id="port"
        path="server.port"
        sources={view.sources}
        activeScope={USER}
      >
        <LocalNumberInput
          id="port"
          value={view.settings.server.port}
          onCommit={vi.fn()}
        />
      </SettingInputRow>
    ));
    expect(screen.getByLabelText(/^Port/)).toHaveValue(9000);
    expect(screen.queryByText("default")).not.toBeInTheDocument();
  });
});

describe("SettingRowInheritanceBoundary", () => {
  it("keeps a part of a composite editor out of the row's field behaviour", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    const full = makeFull({ server: { port: 4000 } });
    inDrawer(full, WORKSPACE, (v) => (
      <SettingInputRow
        label="Port"
        id="port"
        path="server.port"
        sources={v.sources}
        onReset={onReset}
        activeScope={WORKSPACE}
      >
        <SettingRowInheritanceBoundary>
          <LocalTextInput
            aria-label="part"
            value=""
            placeholder="own placeholder"
            onCommit={onCommit}
          />
        </SettingRowInheritanceBoundary>
      </SettingInputRow>
    ));
    const part = screen.getByLabelText("part");
    expect(part).toHaveAttribute("placeholder", "own placeholder");
    fireEvent.change(part, { target: { value: "a" } });
    fireEvent.change(part, { target: { value: "" } });
    fireEvent.blur(part);
    expect(onReset).not.toHaveBeenCalled();
  });
});

describe("terminal control bar editor in the drawer", () => {
  const shortcut = { id: "s1", label: "Deploy", sequence: "\\x04" };
  const shortcutLayout = { bar: [], popup: ["s1"], hidden: [] };

  function bar(
    full: FullGlobalSettings,
    scope: SettingWriteScope,
    onUpdate = vi.fn(),
    onReset = vi.fn()
  ) {
    inDrawer(full, scope, (v) => (
      <TerminalControlBarEditor
        settings={v}
        activeScope={scope}
        onUpdate={onUpdate}
        onReset={onReset}
      />
    ));
    return { onUpdate, onReset };
  }

  it("clearing a shortcut label commits the label and does not reset the row", () => {
    const { onUpdate, onReset } = bar(
      makeFull({
        terminal: {
          mobileCustomShortcuts: [shortcut],
          mobileBarLayout: shortcutLayout,
        },
      } as PartialCtrlYokeSettings),
      USER
    );
    const label = screen.getByLabelText("Shortcut 1 label");
    fireEvent.change(label, { target: { value: "" } });
    fireEvent.blur(label);
    expect(onReset).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledWith(SHORTCUTS, [
      { ...shortcut, label: "" },
    ]);
  });

  it("clearing the sequence commits it and leaves edit mode", async () => {
    const { onUpdate, onReset } = bar(
      makeFull({
        terminal: {
          mobileCustomShortcuts: [shortcut],
          mobileBarLayout: shortcutLayout,
        },
      } as PartialCtrlYokeSettings),
      USER
    );
    await userEvent.click(screen.getByLabelText("Shortcut 1 sequence"));
    const input = screen.getByLabelText("Shortcut 1 sequence");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onReset).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledWith(SHORTCUTS, [
      { ...shortcut, sequence: "" },
    ]);
    expect(
      screen.getByLabelText("Shortcut 1 sequence").tagName.toLowerCase()
    ).toBe("button");
  });

  it("keeps each label's own placeholder while the row inherits", () => {
    bar(
      makeFull({
        terminal: {
          mobileCustomShortcuts: [shortcut],
          mobileBarLayout: shortcutLayout,
        },
      } as PartialCtrlYokeSettings),
      WORKSPACE
    );
    expect(screen.getByLabelText("Shortcut 1 label")).toHaveAttribute(
      "placeholder",
      "Label"
    );
  });

  it("shows the row as set, and resettable, when the layer only sets the layout", () => {
    const layout = { bar: ["ctrl"], popup: [], hidden: [] };
    const { onReset } = bar(
      makeFull({
        terminal: { mobileBarLayout: layout },
      } as PartialCtrlYokeSettings),
      USER
    );
    expect(screen.queryByText("default")).not.toBeInTheDocument();
    const reset = screen.getByRole("button", {
      name: "Reset Custom shortcuts",
    });
    expect(reset).not.toBeDisabled();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledWith(SHORTCUTS);
    expect(onReset).toHaveBeenCalledWith(LAYOUT);
  });

  it("labels the row as inheriting when the layer sets neither path", () => {
    bar(makeFull({}), USER);
    expect(screen.getAllByText("default").length).toBeGreaterThan(0);
  });

  it("does not copy inherited legacy shortcuts into an inheriting layer", () => {
    const legacy = { label: "Old", sequence: "\\x03" };
    const { onUpdate } = bar(
      makeFull({
        terminal: { mobileCustomShortcuts: [legacy] },
      } as unknown as PartialCtrlYokeSettings),
      WORKSPACE
    );
    expect(onUpdate).not.toHaveBeenCalledWith(SHORTCUTS, expect.anything());
  });

  it("still backfills ids into a layer that holds the shortcuts", () => {
    const legacy = { label: "Old", sequence: "\\x03" };
    const { onUpdate } = bar(
      makeFull({
        terminal: { mobileCustomShortcuts: [legacy] },
      } as unknown as PartialCtrlYokeSettings),
      USER
    );
    expect(onUpdate).toHaveBeenCalledWith(SHORTCUTS, [
      expect.objectContaining({ label: "Old", id: expect.any(String) }),
    ]);
  });
});

describe("model pricing in the drawer", () => {
  beforeEach(() => {
    useHarnessUsageStore.setState({ snapshotsByHarness: {} });
    useWorkspaceStatsStore.setState({ snapshot: undefined });
  });

  it("clearing a rate edits the override and does not reset every override", () => {
    const pricing = {
      [HARNESS_IDS.CLAUDE_CLI]: {
        "gpt-4.1": { inputPerMTok: 2, outputPerMTok: 8, cachedInputPerMTok: 1 },
      },
    };
    const full = {
      ...makeFull({}, { modelPricing: pricing } as PartialCtrlYokeSettings),
      modelPricingByScope: { user: {}, workspace: pricing },
    } as FullGlobalSettings;
    const onUpdate = vi.fn();
    const onReset = vi.fn();
    inDrawer(full, WORKSPACE, (v) => (
      <StatsUsageSection
        showCostEstimates
        settings={v}
        activeScope={WORKSPACE}
        onUpdate={onUpdate}
        onReset={onReset}
      />
    ));
    const rate = screen.getByRole("spinbutton", {
      name: "Input rate for gpt-4.1",
    });
    fireEvent.change(rate, { target: { value: "" } });
    fireEvent.blur(rate);
    expect(onReset).not.toHaveBeenCalled();
    expect(onUpdate).toHaveBeenCalledWith("modelPricing", expect.anything());
    expect(within(document.body).getByText("gpt-4.1")).toBeInTheDocument();
  });
});

describe("permission lists in the drawer", () => {
  function permissions(
    full: FullGlobalSettings,
    scope: SettingWriteScope,
    onUpdate = vi.fn()
  ) {
    inDrawer(full, scope, (v) => (
      <DefaultsPermissionsPage
        settings={v}
        activeScope={scope}
        onUpdate={onUpdate}
        onReset={vi.fn()}
      />
    ));
    return onUpdate;
  }

  const user = {
    defaults: { toolPermissions: { allowedTools: ["read", "grep"] } },
  } as unknown as PartialCtrlYokeSettings;

  it("focusing and leaving an inherited list writes nothing", () => {
    const onUpdate = permissions(makeFull(user), WORKSPACE);
    const editor = screen.getByRole("textbox", {
      name: "Allowed tools (one per line)",
    });
    fireEvent.focus(editor);
    fireEvent.blur(editor);
    expect(onUpdate).not.toHaveBeenCalledWith(
      "defaults.toolPermissions.allowedTools",
      expect.anything()
    );
  });
});
