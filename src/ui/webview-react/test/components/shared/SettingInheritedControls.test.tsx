import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  FONT_SIZE_LIMITS,
} from "@root/types/CtrlYokeSettings";
import { SETTING_SCOPES } from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { CustomSelect } from "@components/shared/CustomSelect";
import {
  LocalNumberInput,
  LocalTextInput,
} from "@components/shared/LocalInputs";
import { NumberField } from "@components/shared/NumberField";
import { SettingInputRow } from "@components/shared/SettingInputRow";
import { SettingToggleRow } from "@components/shared/SettingToggleRow";
import { FontSizeStepper } from "@components/settings/FontSizeStepper";
import { SettingsLayerContext } from "@components/settings/SettingsLayerContext";
import {
  buildScopeSettingsView,
  describeInheritance,
} from "@components/settings/settingsLayerView";

type Byscope = NonNullable<FullGlobalSettings["settingsByScope"]>;

function makeFull(byScope: Partial<Byscope>): FullGlobalSettings {
  return {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: {},
    isMultiRoot: false,
    settingsByScope: { user: {}, workspace: {}, ...byScope },
  };
}

/** Renders `children(view)` inside the drawer's layer context. */
function inDrawer(
  full: FullGlobalSettings,
  activeScope: SettingWriteScope,
  children: (view: FullGlobalSettings) => React.ReactNode
) {
  const view = buildScopeSettingsView(full, activeScope);
  return render(
    <SettingsLayerContext.Provider
      value={{ full, activeScope, setActiveScope: vi.fn() }}
    >
      {children(view)}
    </SettingsLayerContext.Provider>
  );
}

const DEFAULT_PORT = CTRLYOKE_SETTINGS_DEFAULTS.server.port;
const DEFAULT_LINE_HEIGHT = CTRLYOKE_SETTINGS_DEFAULTS.terminal.lineHeight;
const DEFAULT_FONT = CTRLYOKE_SETTINGS_DEFAULTS.ui.outputFontSize;

function portRow(
  view: FullGlobalSettings,
  scope: SettingWriteScope,
  onCommit: (v: number | undefined) => void,
  onReset: (p: string) => void
) {
  return (
    <SettingInputRow
      label="Port"
      id="port"
      path="server.port"
      sources={view.sources}
      onReset={onReset}
      activeScope={scope}
    >
      <LocalNumberInput
        id="port"
        value={view.settings.server.port}
        onCommit={onCommit}
      />
    </SettingInputRow>
  );
}

describe("describeInheritance", () => {
  it("names exactly one source", () => {
    expect(
      describeInheritance({ inheritedFrom: "user", inheritedValue: 14 })
    ).toEqual({ text: "inherits user: 14", label: "inherited from user" });
    expect(
      describeInheritance({ inheritedFrom: "default", inheritedValue: 12 })
    ).toEqual({ text: "default: 12", label: "default" });
  });
});

describe("number inputs inheriting", () => {
  it("shows empty with an inherits-user placeholder on the workspace tab", () => {
    const full = makeFull({ user: { server: { port: 4000 } } });
    inDrawer(full, SETTING_SCOPES.WORKSPACE, (v) =>
      portRow(v, SETTING_SCOPES.WORKSPACE, vi.fn(), vi.fn())
    );
    const input = screen.getByLabelText(/^Port/) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).toHaveAttribute("placeholder", "inherits user: 4000");
    expect(screen.getByText("inherited from user")).toBeInTheDocument();
  });

  it("shows the default when nothing sets it", () => {
    inDrawer(makeFull({}), SETTING_SCOPES.USER, (v) =>
      portRow(v, SETTING_SCOPES.USER, vi.fn(), vi.fn())
    );
    expect(screen.getByLabelText(/^Port/)).toHaveAttribute(
      "placeholder",
      `default: ${DEFAULT_PORT}`
    );
  });

  it("typing writes the key; clearing an unchanged inheriting field writes nothing", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    inDrawer(makeFull({}), SETTING_SCOPES.USER, (v) =>
      portRow(v, SETTING_SCOPES.USER, onCommit, onReset)
    );
    const input = screen.getByLabelText(/^Port/);
    fireEvent.change(input, { target: { value: "4500" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(4500);

    onCommit.mockClear();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
  });
});

describe("number inputs with an own value", () => {
  it("renders the value with no placeholder and clearing deletes the key", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    const full = makeFull({ user: { server: { port: 4000 } } });
    inDrawer(full, SETTING_SCOPES.USER, (v) =>
      portRow(v, SETTING_SCOPES.USER, onCommit, onReset)
    );
    const input = screen.getByLabelText(/^Port/) as HTMLInputElement;
    expect(input.value).toBe("4000");
    expect(input).not.toHaveAttribute("placeholder");
    expect(screen.queryByText("inherited from user")).toBeNull();

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onReset).toHaveBeenCalledWith("server.port");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("lets Reset delete the user value hidden by a workspace override", () => {
    const onReset = vi.fn();
    const full = makeFull({
      user: { server: { port: 4000 } },
      workspace: { server: { port: 5000 } },
    });
    inDrawer(full, SETTING_SCOPES.USER, (v) =>
      portRow(v, SETTING_SCOPES.USER, vi.fn(), onReset)
    );
    expect((screen.getByLabelText(/^Port/) as HTMLInputElement).value).toBe(
      "4000"
    );
    fireEvent.click(screen.getByRole("button", { name: "Reset Port" }));
    expect(onReset).toHaveBeenCalledWith("server.port");
  });
});

describe("outside the drawer", () => {
  it("number inputs keep today's behaviour", () => {
    const onCommit = vi.fn();
    render(
      <SettingInputRow label="Port" id="port">
        <LocalNumberInput id="port" value={4000} onCommit={onCommit} />
      </SettingInputRow>
    );
    const input = screen.getByLabelText(/^Port/);
    expect(input).not.toHaveAttribute("placeholder");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(0);
  });

  it("selects and steppers are not dimmed", () => {
    render(
      <SettingInputRow label="Size" id="s">
        <FontSizeStepper
          value={12}
          limits={FONT_SIZE_LIMITS.output}
          subject="output font size"
          onChange={vi.fn()}
        />
      </SettingInputRow>
    );
    expect(screen.getByText("12")).not.toHaveClass("opacity-50");
  });
});

describe("text inputs", () => {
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

  it("inheriting from user is empty with a placeholder; typing writes", () => {
    const onCommit = vi.fn();
    const full = makeFull({
      user: { terminal: { shellExecutable: "/bin/zsh" } },
    });
    inDrawer(full, SETTING_SCOPES.WORKSPACE, (v) =>
      shellRow(v, SETTING_SCOPES.WORKSPACE, onCommit, vi.fn())
    );
    const input = screen.getByLabelText(/^Shell/) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).toHaveAttribute("placeholder", "inherits user: /bin/zsh");
    fireEvent.change(input, { target: { value: "/bin/fish" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith("/bin/fish");
  });

  it("clearing an own value deletes the key instead of writing an empty string", () => {
    const onCommit = vi.fn();
    const onReset = vi.fn();
    const full = makeFull({
      workspace: { terminal: { shellExecutable: "/bin/fish" } },
    });
    inDrawer(full, SETTING_SCOPES.WORKSPACE, (v) =>
      shellRow(v, SETTING_SCOPES.WORKSPACE, onCommit, onReset)
    );
    const input = screen.getByLabelText(/^Shell/);
    expect((input as HTMLInputElement).value).toBe("/bin/fish");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onReset).toHaveBeenCalledWith("terminal.shellExecutable");
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("NumberField", () => {
  function field(
    view: FullGlobalSettings,
    scope: SettingWriteScope,
    onChange: (v: number) => void,
    onReset: (p: string) => void
  ) {
    return (
      <NumberField
        id="lh"
        label="Line height"
        value={view.settings.terminal.lineHeight}
        min={1}
        max={2}
        step={0.1}
        onChange={onChange}
        path="terminal.lineHeight"
        sources={view.sources}
        onReset={onReset}
        activeScope={scope}
      />
    );
  }

  it("inherits the default as a placeholder and typing writes a clamped value", () => {
    const onChange = vi.fn();
    inDrawer(makeFull({}), SETTING_SCOPES.USER, (v) =>
      field(v, SETTING_SCOPES.USER, onChange, vi.fn())
    );
    const input = screen.getByLabelText(/^Line height/) as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input).toHaveAttribute(
      "placeholder",
      `default: ${DEFAULT_LINE_HEIGHT}`
    );
    expect(screen.queryByText(/Enter a value from/)).toBeNull();
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it("clearing an own value deletes the key", () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    const full = makeFull({ user: { terminal: { lineHeight: 1.5 } } });
    inDrawer(full, SETTING_SCOPES.USER, (v) =>
      field(v, SETTING_SCOPES.USER, onChange, onReset)
    );
    const input = screen.getByLabelText(/^Line height/);
    expect((input as HTMLInputElement).value).toBe("1.5");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onReset).toHaveBeenCalledWith("terminal.lineHeight");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("outside the drawer an empty field still validates as before", () => {
    render(
      <NumberField
        id="lh"
        label="Line height"
        value={1.5}
        min={1}
        max={2}
        step={0.1}
        onChange={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText(/^Line height/), {
      target: { value: "" },
    });
    expect(screen.getByText("Enter a value from 1 to 2.")).toBeInTheDocument();
  });
});

describe("toggles", () => {
  function toggle(view: FullGlobalSettings, onChange: (v: boolean) => void) {
    return (
      <SettingToggleRow
        label="Auto load"
        path="general.autoLoadRecentSession"
        checked={view.settings.general.autoLoadRecentSession}
        onChange={onChange}
      />
    );
  }

  it("dims the inherited value with its source and the first change writes explicitly", () => {
    const onChange = vi.fn();
    const full = makeFull({
      user: { general: { autoLoadRecentSession: true } },
    });
    inDrawer(full, SETTING_SCOPES.WORKSPACE, (v) => toggle(v, onChange));
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box).toHaveClass("opacity-50");
    expect(screen.getByText("inherited from user")).toHaveAttribute(
      "title",
      "inherits user: on"
    );
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("labels a default and leaves an own value undimmed", () => {
    inDrawer(makeFull({}), SETTING_SCOPES.USER, (v) => toggle(v, vi.fn()));
    expect(screen.getByText("default")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toHaveClass("opacity-50");

    const own = makeFull({
      user: { general: { autoLoadRecentSession: false } },
    });
    document.body.innerHTML = "";
    inDrawer(own, SETTING_SCOPES.USER, (v) => toggle(v, vi.fn()));
    expect(screen.getByRole("checkbox")).not.toHaveClass("opacity-50");
    expect(screen.queryByText("default")).toBeNull();
  });
});

describe("selects", () => {
  const options = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
  ];

  it("dims the trigger while inheriting and the first pick writes explicitly", () => {
    const onChange = vi.fn();
    const full = makeFull({ user: { ui: { outputFontSize: 14 } } });
    inDrawer(full, SETTING_SCOPES.WORKSPACE, (v) => (
      <SettingInputRow
        label="Pick"
        id="pick"
        path="ui.outputFontSize"
        sources={v.sources}
        onReset={vi.fn()}
        activeScope={SETTING_SCOPES.WORKSPACE}
      >
        <CustomSelect
          id="pick"
          value="a"
          options={options}
          onChange={onChange}
        />
      </SettingInputRow>
    ));
    const trigger = document.getElementById("pick") as HTMLElement;
    expect(trigger).toHaveClass("opacity-60");
    expect(screen.getByText("inherited from user")).toBeInTheDocument();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByText("Beta"));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("is not dimmed when the layer holds a value", () => {
    const full = makeFull({ user: { ui: { outputFontSize: 14 } } });
    inDrawer(full, SETTING_SCOPES.USER, (v) => (
      <SettingInputRow
        label="Pick"
        id="pick"
        path="ui.outputFontSize"
        sources={v.sources}
        onReset={vi.fn()}
        activeScope={SETTING_SCOPES.USER}
      >
        <CustomSelect
          id="pick"
          value="a"
          options={options}
          onChange={vi.fn()}
        />
      </SettingInputRow>
    ));
    expect(document.getElementById("pick") as HTMLElement).not.toHaveClass(
      "opacity-60"
    );
  });
});

describe("font size stepper", () => {
  function stepper(view: FullGlobalSettings, onChange: (v: number) => void) {
    return (
      <SettingInputRow
        label="Output font size"
        id="of"
        path="ui.outputFontSize"
        sources={view.sources}
        onReset={vi.fn()}
        activeScope={SETTING_SCOPES.WORKSPACE}
      >
        <FontSizeStepper
          value={view.settings.ui.outputFontSize}
          limits={FONT_SIZE_LIMITS.output}
          subject="output font size"
          onChange={onChange}
        />
      </SettingInputRow>
    );
  }

  it("dims the inherited number, explains it in the tooltip and writes inherited ± 1", () => {
    const onChange = vi.fn();
    const full = makeFull({ user: { ui: { outputFontSize: 14 } } });
    inDrawer(full, SETTING_SCOPES.WORKSPACE, (v) => stepper(v, onChange));
    const value = screen.getByText("14");
    expect(value).toHaveClass("opacity-50");
    expect(value).toHaveAttribute("title", "inherits user: 14");
    fireEvent.click(
      screen.getByRole("button", { name: "Increase output font size" })
    );
    expect(onChange).toHaveBeenLastCalledWith(15);
    fireEvent.click(
      screen.getByRole("button", { name: "Decrease output font size" })
    );
    expect(onChange).toHaveBeenLastCalledWith(13);
  });

  it("names the default when nobody sets it, and undims an own value", () => {
    inDrawer(makeFull({}), SETTING_SCOPES.WORKSPACE, (v) =>
      stepper(v, vi.fn())
    );
    expect(screen.getByText(String(DEFAULT_FONT))).toHaveAttribute(
      "title",
      `default: ${DEFAULT_FONT}`
    );

    document.body.innerHTML = "";
    const own = makeFull({ workspace: { ui: { outputFontSize: 16 } } });
    inDrawer(own, SETTING_SCOPES.WORKSPACE, (v) => stepper(v, vi.fn()));
    expect(screen.getByText("16")).not.toHaveClass("opacity-50");
  });
});
