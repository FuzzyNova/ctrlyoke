import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  type PartialCtrlYokeSettings,
} from "@root/types/CtrlYokeSettings";
import {
  SETTING_PATHS,
  SETTING_SCOPES,
  STEP_COLOR_MODES,
} from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { DefaultsPermissionsPage } from "@components/settings/defaults/DefaultsPermissionsPage";
import { DefaultsValidationPage } from "@components/settings/defaults/DefaultsValidationPage";
import { GeneralSection } from "@components/settings/GeneralSection";
import { StatsUsageSection } from "@components/settings/stats/StatsUsageSection";
import { SettingsLayerContext } from "@components/settings/SettingsLayerContext";
import {
  buildScopeSettingsView,
  resolveSettingLayerState,
} from "@components/settings/settingsLayerView";
import { InheritedDim } from "@components/shared/InheritedDim";
import { LocalTextarea } from "@components/shared/LocalInputs";
import { SettingColorInput } from "@components/shared/SettingColorInput";
import { SettingInputRow } from "@components/shared/SettingInputRow";
import { useHarnessUsageStore } from "@store/harnessUsageStore";
import { useWorkspaceStatsStore } from "@store/workspaceStatsStore";

const { USER, WORKSPACE } = SETTING_SCOPES;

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

/** Renders `children(view)` the way the settings drawer does for `scope`. */
function inDrawer(
  full: FullGlobalSettings,
  scope: SettingWriteScope,
  children: (view: FullGlobalSettings) => React.ReactNode,
  setActiveScope = vi.fn()
) {
  const view = buildScopeSettingsView(full, scope);
  return render(
    <SettingsLayerContext.Provider
      value={{ full, activeScope: scope, setActiveScope }}
    >
      {children(view)}
    </SettingsLayerContext.Provider>
  );
}

describe("user-only settings", () => {
  it("show the user value on the workspace tab, with nothing inherited", () => {
    const full = makeFull({ worktrees: { root: "/wt" } });
    const state = resolveSettingLayerState(full, WORKSPACE, "worktrees.root");
    expect(state.hasOwnValue).toBe(true);
    expect(state.hasLayerValue).toBe(false);
    expect(state.ownValue).toBe("/wt");
    expect(state.alsoSetIn).toBeUndefined();
  });

  it("show no inherited label for an unset user-only setting", () => {
    const full = makeFull({});
    const state = resolveSettingLayerState(
      full,
      WORKSPACE,
      "statusLine.useDifferentFormatPerHarness"
    );
    expect(state.inheritedFrom).toBe("default");
    expect(state.alsoSetIn).toBeUndefined();
  });
});

describe("SettingColorInput", () => {
  it("does not commit an uppercase value on focus and blur", () => {
    const onCommit = vi.fn();
    render(
      <SettingColorInput id="icon-bg" value="#3994BC" onCommit={onCommit} />
    );
    const picker = document.getElementById("icon-bg") as HTMLInputElement;
    fireEvent.focus(picker);
    fireEvent.blur(picker);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("does not commit a three-digit hex value on focus and blur", () => {
    const onCommit = vi.fn();
    render(<SettingColorInput id="icon-bg" value="#abc" onCommit={onCommit} />);
    const picker = document.getElementById("icon-bg") as HTMLInputElement;
    fireEvent.focus(picker);
    fireEvent.blur(picker);
    expect(onCommit).not.toHaveBeenCalled();
  });

  function colorRow(
    view: FullGlobalSettings,
    scope: SettingWriteScope,
    onCommit: (v: string) => void,
    onReset: (p: string) => void
  ) {
    return (
      <SettingInputRow
        label="Script color"
        id="script-color"
        path="ui.harnessColors.script"
        sources={view.sources}
        onReset={onReset}
        activeScope={scope}
      >
        <SettingColorInput
          id="script-color"
          value={view.settings.ui.harnessColors.script}
          onCommit={onCommit}
        />
      </SettingInputRow>
    );
  }
  const input = () =>
    document.getElementById("script-color") as HTMLInputElement;
  const full = makeFull(
    { ui: { harnessColors: { script: "#112233" } } },
    { ui: { harnessColors: { script: "#445566" } } }
  );

  it("shows each layer's own color and resets that layer", () => {
    const onReset = vi.fn();
    inDrawer(full, USER, (v) => colorRow(v, USER, vi.fn(), onReset));
    expect(input().value).toBe("#112233");
    expect(screen.queryByText("inherited from user")).not.toBeInTheDocument();
    expect(screen.getByText("also set in workspace")).toBeInTheDocument();
    const reset = screen.getByRole("button", { name: "Reset Script color" });
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledWith("ui.harnessColors.script");
  });

  it("shows the inherited color dimmed and writes nothing on focus/blur", () => {
    const onCommit = vi.fn();
    const inheriting = makeFull({
      ui: { harnessColors: { script: "#112233" } },
    });
    inDrawer(inheriting, WORKSPACE, (v) =>
      colorRow(v, WORKSPACE, onCommit, vi.fn())
    );
    expect(input().value).toBe("#112233");
    expect(screen.getByText("inherited from user")).toBeInTheDocument();
    expect(input().parentElement).toHaveAttribute(
      "title",
      "inherits user: #112233"
    );
    expect(input().parentElement).toHaveClass("opacity-60");
    expect(
      screen.getByRole("button", { name: "Reset Script color" })
    ).toBeDisabled();

    fireEvent.focus(input());
    fireEvent.blur(input());
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.change(input(), { target: { value: "#abcdef" } });
    fireEvent.blur(input());
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("#abcdef");
  });
});

describe("GeneralSection script step color", () => {
  const withColor = makeFull(
    {
      ui: {
        stepColorMode: STEP_COLOR_MODES.HARNESS,
        harnessColors: { script: "#112233" },
      },
    },
    {}
  );

  it("inherits the user color on the workspace tab and writes on change", () => {
    const onUpdate = vi.fn();
    inDrawer(withColor, WORKSPACE, (v) => (
      <GeneralSection
        settings={v}
        activeScope={WORKSPACE}
        onUpdate={onUpdate}
        onReset={vi.fn()}
      />
    ));
    const picker = document.getElementById(
      "ui-step-colors-script"
    ) as HTMLInputElement;
    expect(picker.value).toBe("#112233");
    expect(picker.parentElement).toHaveAttribute(
      "title",
      "inherits user: #112233"
    );
    fireEvent.change(picker, { target: { value: "#00ff00" } });
    fireEvent.blur(picker);
    expect(onUpdate).toHaveBeenCalledWith("ui.harnessColors.script", "#00ff00");
  });

  it("resets the user layer on the user tab", () => {
    const onReset = vi.fn();
    inDrawer(withColor, USER, (v) => (
      <GeneralSection
        settings={v}
        activeScope={USER}
        onUpdate={vi.fn()}
        onReset={onReset}
      />
    ));
    const picker = document.getElementById(
      "ui-step-colors-script"
    ) as HTMLInputElement;
    expect(picker.parentElement).not.toHaveAttribute("title");
    const reset = screen.getByRole("button", {
      name: /^Reset Script step color/,
    });
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledWith("ui.harnessColors.script");
  });
});

describe("LocalTextarea inheriting", () => {
  function promptRow(
    view: FullGlobalSettings,
    scope: SettingWriteScope,
    onCommit: (v: string) => void,
    onReset: (p: string) => void,
    placeholder?: string
  ) {
    return (
      <SettingInputRow
        label="System prompt"
        id="prompt"
        path="commit.systemPrompt"
        sources={view.sources}
        onReset={onReset}
        activeScope={scope}
      >
        <LocalTextarea
          id="prompt"
          value={view.settings.commit.systemPrompt}
          onCommit={onCommit}
          placeholder={placeholder}
        />
      </SettingInputRow>
    );
  }
  const area = () => document.getElementById("prompt") as HTMLTextAreaElement;

  it("shows empty with the inherited text, and typing writes", () => {
    const onCommit = vi.fn();
    inDrawer(
      makeFull({ commit: { systemPrompt: "be terse" } }),
      WORKSPACE,
      (v) => promptRow(v, WORKSPACE, onCommit, vi.fn(), "Built-in prompt")
    );
    expect(area().value).toBe("");
    expect(area()).toHaveAttribute("placeholder", "inherits user: be terse");
    fireEvent.change(area(), { target: { value: "mine" } });
    fireEvent.blur(area());
    expect(onCommit).toHaveBeenCalledWith("mine");
  });

  it("keeps the caller's placeholder when only the default applies", () => {
    inDrawer(makeFull({}), USER, (v) =>
      promptRow(v, USER, vi.fn(), vi.fn(), "Built-in prompt")
    );
    expect(area()).toHaveAttribute("placeholder", "Built-in prompt");
  });

  it("clearing an own value over a non-empty inherited default writes an explicit empty string", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    inDrawer(makeFull({ commit: { systemPrompt: "be terse" } }), USER, (v) =>
      promptRow(v, USER, onCommit, onReset)
    );
    expect(area().value).toBe("be terse");
    fireEvent.change(area(), { target: { value: "" } });
    fireEvent.blur(area());
    expect(onCommit).toHaveBeenCalledWith("");
    expect(onReset).not.toHaveBeenCalled();
  });
});

describe("InheritedDim", () => {
  it("dims an enclosing row's control only while inheriting", () => {
    const full = makeFull({ general: { defaultTemplate: "mine" } });
    const row = (view: FullGlobalSettings, scope: SettingWriteScope) => (
      <SettingInputRow
        label="Template"
        path="general.defaultTemplate"
        sources={view.sources}
        activeScope={scope}
      >
        <InheritedDim>
          <input type="color" data-testid="sel" aria-label="Template" />
        </InheritedDim>
      </SettingInputRow>
    );
    const { unmount } = inDrawer(full, WORKSPACE, (v) => row(v, WORKSPACE));
    expect(screen.getByTestId("sel").parentElement).toHaveClass("opacity-60");
    expect(screen.getByTestId("sel").parentElement).toHaveAttribute(
      "title",
      "inherits user: mine"
    );
    unmount();
    inDrawer(full, USER, (v) => row(v, USER));
    expect(screen.getByTestId("sel").parentElement).not.toHaveClass(
      "opacity-60"
    );
  });

  it("is a plain wrapper outside the drawer", () => {
    render(
      <InheritedDim>
        <span data-testid="child" />
      </InheritedDim>
    );
    expect(screen.getByTestId("child").parentElement).not.toHaveAttribute(
      "title"
    );
  });
});

describe("DefaultsPermissionsPage headless approval timeout", () => {
  const user = {
    defaults: { toolPermissions: { headlessApprovalTimeoutSec: 90 } },
  } as PartialCtrlYokeSettings;
  const workspace = {
    defaults: { toolPermissions: { headlessApprovalTimeoutSec: 45 } },
  } as PartialCtrlYokeSettings;
  const field = () =>
    screen.getByLabelText(
      "Headless approval timeout in seconds"
    ) as HTMLInputElement;

  function page(
    full: FullGlobalSettings,
    scope: SettingWriteScope,
    onUpdate = vi.fn(),
    onReset = vi.fn()
  ) {
    inDrawer(full, scope, (v) => (
      <DefaultsPermissionsPage
        settings={v}
        activeScope={scope}
        onUpdate={onUpdate}
        onReset={onReset}
      />
    ));
    return { onUpdate, onReset };
  }

  it("shows each tab's own value", () => {
    const full = makeFull(user, workspace);
    page(full, USER);
    expect(field().value).toBe("90");
  });

  it("shows empty with the inherited placeholder when the layer sets nothing", () => {
    page(makeFull(user), WORKSPACE);
    expect(field().value).toBe("");
    expect(field()).toHaveAttribute("placeholder", "inherits user: 90");
  });

  it("writes a clamped value and clears by deleting the key", () => {
    const { onUpdate, onReset } = page(makeFull(user, workspace), WORKSPACE);
    expect(field().value).toBe("45");
    fireEvent.change(field(), { target: { value: "9000" } });
    fireEvent.blur(field());
    expect(onUpdate).toHaveBeenCalledWith(
      SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVAL_TIMEOUT_SEC,
      600
    );
    fireEvent.change(field(), { target: { value: "" } });
    fireEvent.blur(field());
    expect(onReset).toHaveBeenCalledWith(
      SETTING_PATHS.DEFAULTS_TOOL_PERMISSIONS_HEADLESS_APPROVAL_TIMEOUT_SEC
    );
  });
});

describe("DefaultsValidationPage aggregate settings", () => {
  const behavior = { onFail: "stop", maxRetries: 2 };
  const user = {
    defaults: { errorBehavior: behavior },
  } as PartialCtrlYokeSettings;
  const workspace = {
    defaults: { errorBehavior: { ...behavior, maxRetries: 5 } },
  } as PartialCtrlYokeSettings;

  function page(
    full: FullGlobalSettings,
    scope: SettingWriteScope,
    onReset = vi.fn(),
    setActiveScope = vi.fn()
  ) {
    inDrawer(
      full,
      scope,
      (v) => (
        <DefaultsValidationPage
          settings={v}
          activeScope={scope}
          onUpdate={vi.fn()}
          onReset={onReset}
        />
      ),
      setActiveScope
    );
    return { onReset, setActiveScope };
  }

  it("on the user tab, a workspace override still leaves the user value resettable", () => {
    const { onReset, setActiveScope } = page(makeFull(user, workspace), USER);
    const reset = screen.getByRole("button", {
      name: "Reset Default Error Behavior",
    });
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledWith("defaults.errorBehavior");
    fireEvent.click(screen.getByText("also set in workspace"));
    expect(setActiveScope).toHaveBeenCalledWith(WORKSPACE);
  });

  it("on the workspace tab with no override, says what it inherits and disables Reset", () => {
    page(makeFull(user), WORKSPACE);
    expect(
      screen.getAllByText("inherited from user").length
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByRole("button", { name: "Reset Default Error Behavior" })
    ).toBeDisabled();
    // "inherited from user" already names the layer; no second hint.
    expect(screen.queryByText("also set in user")).not.toBeInTheDocument();
  });

  it("labels an object nobody sets as the default", () => {
    page(makeFull({}), USER);
    expect(screen.getAllByText("default").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/also set in/)).not.toBeInTheDocument();
  });
});

describe("StatsUsageSection quota percent direction", () => {
  beforeEach(() => {
    useHarnessUsageStore.setState({ snapshotsByHarness: {} });
    useWorkspaceStatsStore.setState({ snapshot: undefined });
  });

  function stats(
    full: FullGlobalSettings,
    scope: SettingWriteScope,
    onReset = vi.fn()
  ) {
    inDrawer(full, scope, (v) => (
      <StatsUsageSection
        showCostEstimates={false}
        settings={v}
        activeScope={scope}
        onUpdate={vi.fn()}
        onReset={onReset}
      />
    ));
    return onReset;
  }

  const user = { usageTracking: { percentDirection: "remaining" } };

  it("dims the inherited choice on the workspace tab and describes its source", () => {
    stats(makeFull(user as PartialCtrlYokeSettings), WORKSPACE);
    expect(screen.getByText("inherited from user")).toBeInTheDocument();
    expect(
      screen
        .getAllByTitle("inherits user: remaining")
        .some((el) => el.classList.contains("opacity-60"))
    ).toBe(true);
  });

  it("shows the layer's own value and resets it on the user tab", () => {
    const onReset = stats(
      makeFull(
        user as PartialCtrlYokeSettings,
        {
          usageTracking: { percentDirection: "used" },
        } as PartialCtrlYokeSettings
      ),
      USER
    );
    expect(screen.queryByTitle(/^inherits/)).not.toBeInTheDocument();
    expect(screen.getByText("also set in workspace")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Reset Quota percent direction" })
    );
    expect(onReset).toHaveBeenCalledWith("usageTracking.percentDirection");
  });
});
