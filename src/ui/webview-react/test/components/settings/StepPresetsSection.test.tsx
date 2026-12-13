import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StepPresetsSection } from "@components/settings/StepPresetsSection";
import { chooseCustomSelectOption } from "../../fixtures/customSelect";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  SETTING_PATHS,
  SETTING_SCOPES,
} from "@root/types/DashboardConstants";
import { useEditorStore } from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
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

const P = SETTING_PATHS.STEP_PRESETS;
const own: StepPreset = {
  description: "Mine",
  step: { prompt: "Check\nthe thing" },
};
const hidden: StepPreset = {
  mcp: false,
  step: { type: "script", script: "npm run lint" },
};
const other: StepPreset = {
  step: { type: "workflow", workflow: "child.ctrlyoke.yaml" },
};
const withParams: StepPreset = {
  params: { branch: { description: "Branch" } },
  step: { prompt: "Merge {branch}" },
};

function setup(scope: SettingWriteScope = SETTING_SCOPES.USER, mine = {}) {
  const update = vi.fn();
  const otherScope =
    scope === SETTING_SCOPES.USER
      ? SETTING_SCOPES.WORKSPACE
      : SETTING_SCOPES.USER;
  const settings = {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: { [P]: scope },
    isMultiRoot: false,
    defaultStepPresetsByScope: { [scope]: ["own"], [otherScope]: ["theirs"] },
    stepPresetsByScope: {
      [scope]: { own, hidden, withParams, ...mine },
      [otherScope]: { theirs: other },
    },
  } as unknown as FullGlobalSettings;
  render(
    <StepPresetsSection
      settings={settings}
      activeScope={scope}
      onUpdate={update}
      onReset={() => undefined}
    />
  );
  return update;
}

const rows = () =>
  screen
    .getAllByTestId(/^global-step-presets-row-/)
    .map((row) => row.dataset.testid);

describe("StepPresetsSection", () => {
  it("shows and preserves inherited workspace defaults on the first toggle", () => {
    const update = vi.fn();
    const full: FullGlobalSettings = {
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: {},
      isMultiRoot: false,
      settingsByScope: {
        user: { defaults: { stepPresets: ["own"] }, stepPresets: { own } },
        workspace: {},
      },
      stepPresetsByScope: { user: { own }, workspace: { theirs: other } },
      defaultStepPresetsByScope: { user: ["own"], workspace: [] },
    };
    render(
      <SettingsLayerContext.Provider
        value={{ full, activeScope: "workspace", setActiveScope: vi.fn() }}
      >
        <StepPresetsSection
          settings={buildScopeSettingsView(full, "workspace")}
          activeScope="workspace"
          onUpdate={update}
          onReset={() => undefined}
        />
      </SettingsLayerContext.Provider>
    );
    expect(screen.getByLabelText("Add own to new workflows")).toBeChecked();
    fireEvent.click(screen.getByLabelText("Add theirs to new workflows"));
    expect(update).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_STEP_PRESETS, [
      "own",
      "theirs",
    ]);
  });
  it("updates defaults in the active scope", () => {
    const update = setup(SETTING_SCOPES.WORKSPACE);
    fireEvent.click(screen.getByLabelText("Add own to new workflows"));
    expect(update).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_STEP_PRESETS,
      []
    );
    fireEvent.click(screen.getByLabelText("Add fix-tests to new workflows"));
    expect(update).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_STEP_PRESETS,
      ["own", "fix-tests"]
    );
  });

  it("lists built-ins, then user, then workspace entries in either scope", () => {
    setup();
    const userOrder = [
      "global-step-presets-row-fix-tests",
      "global-step-presets-row-fix-lint",
      "global-step-presets-row-fix-build",
      "global-step-presets-row-review-changes",
      "global-step-presets-row-merge-branch",
      "global-step-presets-row-own",
      "global-step-presets-row-hidden",
      "global-step-presets-row-withParams",
      "global-step-presets-row-theirs",
    ];
    expect(rows()).toEqual(userOrder);
    cleanup();
    setup(SETTING_SCOPES.WORKSPACE);
    expect(rows()).toEqual([
      ...userOrder.slice(0, 5),
      "global-step-presets-row-theirs",
      ...userOrder.slice(5, 8),
    ]);
  });

  it("says where new presets go, as separate sentences", () => {
    setup(SETTING_SCOPES.WORKSPACE);
    expect(
      screen.getByText(/New items go to Workspace\. An existing entry/)
    ).toBeTruthy();
  });

  it("makes built-ins read-only with Duplicate and no Delete", () => {
    const update = setup();
    expect(screen.queryByLabelText("Delete preset fix-tests")).toBeNull();
    fireEvent.click(screen.getByLabelText("Duplicate preset fix-tests"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      `${P}.fix-testsCopy`,
      expect.objectContaining({
        step: expect.objectContaining({ name: "Fix tests" }),
      })
    );
  });

  it("shows type chip, description, hidden-from-agents and the first line", () => {
    setup();
    const row = within(screen.getByTestId("global-step-presets-row-own"));
    expect(row.getByText("prompt")).toBeTruthy();
    expect(row.getByText("Mine")).toBeTruthy();
    expect(row.getByText("Check")).toBeTruthy();
    const hiddenRow = within(
      screen.getByTestId("global-step-presets-row-hidden")
    );
    expect(hiddenRow.getByText("script")).toBeTruthy();
    expect(hiddenRow.getByText("Hidden from agents")).toBeTruthy();
    expect(hiddenRow.getByText("npm run lint")).toBeTruthy();
    const theirs = within(screen.getByTestId("global-step-presets-row-theirs"));
    expect(theirs.getByText("workflow")).toBeTruthy();
    expect(theirs.getByText("child.ctrlyoke.yaml")).toBeTruthy();
  });

  it("writes a single entry for a new preset, never the whole map", () => {
    const update = setup();
    fireEvent.change(screen.getByLabelText("New preset name"), {
      target: { value: "fresh" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(`${P}.fresh`, { step: { prompt: "" } });
  });

  it("deletes one entry", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("Delete preset own"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(`${P}.own`, undefined);
  });

  it("renames the entry and its default selection", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("own preset"));
    const input = screen.getByLabelText("Name", {
      selector: "#global-step-presets-own-name",
    });
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.blur(input);
    expect(update).toHaveBeenCalledTimes(3);
    expect(update).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_STEP_PRESETS, [
      "renamed",
    ]);
    expect(update).toHaveBeenCalledWith(`${P}.renamed`, own);
    expect(update).toHaveBeenCalledWith(`${P}.own`, undefined);
  });

  it("refuses built-in, duplicate and invalid names", () => {
    const update = setup();
    const input = screen.getByLabelText("New preset name");
    const add = screen.getByRole("button", { name: "Add preset" });
    for (const value of ["fix-tests", "own", "1bad", "has space", "a.b"]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(add);
      expect(
        document.getElementById("global-step-presets-new-name-error")
      ).toBeTruthy();
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("deletes an other-scope entry from the scope that holds it", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("Delete preset theirs"));
    expect(update).toHaveBeenCalledWith(
      `${P}.theirs`,
      undefined,
      SETTING_SCOPES.WORKSPACE
    );
  });

  it("deletes an entry held by both scopes from the active scope first", () => {
    const update = setup(SETTING_SCOPES.USER, {});
    cleanup();
    const shared = { step: { prompt: "x" } };
    const both = vi.fn();
    render(
      <StepPresetsSection
        settings={
          {
            settings: CTRLYOKE_SETTINGS_DEFAULTS,
            sources: {},
            isMultiRoot: false,
            stepPresetsByScope: {
              user: { dup: shared },
              workspace: { dup: shared },
            },
          } as unknown as FullGlobalSettings
        }
        activeScope={SETTING_SCOPES.USER}
        onUpdate={both}
        onReset={() => undefined}
      />
    );
    fireEvent.click(screen.getByLabelText("Delete preset dup"));
    expect(both).toHaveBeenCalledTimes(1);
    expect(both).toHaveBeenCalledWith(`${P}.dup`, undefined);
    expect(update).not.toHaveBeenCalled();
  });

  it("labels the other scope's entries and edits them in that scope", () => {
    const update = setup();
    expect(screen.getByText("workspace")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("theirs preset"));
    const description = screen.getByLabelText("Description", {
      selector: "#global-step-presets-theirs-description",
    });
    expect((description as HTMLInputElement).readOnly).toBe(false);
    fireEvent.change(description, { target: { value: "New" } });
    fireEvent.blur(description);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      `${P}.theirs`,
      { ...other, description: "New" },
      SETTING_SCOPES.WORKSPACE
    );
  });

  it("renames an other-scope entry there and moves its default", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("theirs preset"));
    const name = screen.getByLabelText("Name", {
      selector: "#global-step-presets-theirs-name",
    });
    fireEvent.change(name, { target: { value: "ours" } });
    fireEvent.blur(name);
    expect(update.mock.calls).toEqual([
      [`${P}.ours`, other, SETTING_SCOPES.WORKSPACE],
      [`${P}.theirs`, undefined, SETTING_SCOPES.WORKSPACE],
      [SETTING_PATHS.DEFAULTS_STEP_PRESETS, ["ours"], SETTING_SCOPES.WORKSPACE],
    ]);
  });

  it("refuses a rename to a name already in use", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("theirs preset"));
    const name = screen.getByLabelText("Name", {
      selector: "#global-step-presets-theirs-name",
    });
    fireEvent.change(name, { target: { value: "own" } });
    fireEvent.blur(name);
    expect(update).not.toHaveBeenCalled();
  });

  it("adds and duplicates into the active scope", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("Duplicate preset theirs"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(`${P}.theirsCopy`, other);
  });

  it("opens Edit step on an other-scope entry and saves to its scope", () => {
    setup();
    fireEvent.click(screen.getByLabelText("theirs preset"));
    fireEvent.click(screen.getByRole("button", { name: "Edit step" }));
    const target = useEditorStore.getState().selectionTarget;
    expect(target).toMatchObject({
      kind: EDITOR_TARGET_KINDS.PRESET,
      source: SETTING_SCOPES.WORKSPACE,
      name: "theirs",
    });
  });

  it("edits and renames the active copy of a name both scopes hold", () => {
    const user = { step: { prompt: "u" } };
    const ws = { step: { prompt: "w" } };
    const update = vi.fn();
    render(
      <StepPresetsSection
        settings={
          {
            settings: CTRLYOKE_SETTINGS_DEFAULTS,
            sources: {},
            isMultiRoot: false,
            stepPresetsByScope: { user: { dup: user }, workspace: { dup: ws } },
            defaultStepPresetsByScope: { user: ["dup"], workspace: ["dup"] },
          } as unknown as FullGlobalSettings
        }
        activeScope={SETTING_SCOPES.WORKSPACE}
        onUpdate={update}
        onReset={() => undefined}
      />
    );
    expect(screen.getAllByLabelText("dup preset")).toHaveLength(1);
    fireEvent.click(screen.getByLabelText("dup preset"));
    const name = screen.getByLabelText("Name", {
      selector: "#global-step-presets-dup-name",
    });
    fireEvent.change(name, { target: { value: "renamed" } });
    fireEvent.blur(name);
    // Only the workspace copy and its defaults move; the user copy stays.
    expect(update.mock.calls).toEqual([
      [`${P}.renamed`, ws],
      [`${P}.dup`, undefined],
      [SETTING_PATHS.DEFAULTS_STEP_PRESETS, ["renamed"]],
    ]);
  });

  it("edits description and the MCP toggle as a single entry write", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("own preset"));
    const description = screen.getByLabelText("Description", {
      selector: "#global-step-presets-own-description",
    });
    fireEvent.change(description, { target: { value: "New" } });
    fireEvent.blur(description);
    expect(update).toHaveBeenLastCalledWith(`${P}.own`, {
      ...own,
      description: "New",
    });
    fireEvent.click(screen.getByLabelText("Available to agents (MCP) for own"));
    expect(update).toHaveBeenLastCalledWith(`${P}.own`, { ...own, mcp: false });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("re-enables a hidden preset by dropping mcp", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("hidden preset"));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for hidden")
    );
    expect(update).toHaveBeenCalledWith(`${P}.hidden`, {
      step: hidden.step,
    });
  });

  it("edits params: required chip, default, type, add and remove", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("withParams preset"));
    expect(screen.getByText("Required")).toBeTruthy();

    const def = screen.getByLabelText("Default of param branch");
    fireEvent.change(def, { target: { value: "main" } });
    fireEvent.blur(def);
    expect(update).toHaveBeenLastCalledWith(`${P}.withParams`, {
      ...withParams,
      params: { branch: { description: "Branch", default: "main" } },
    });

    chooseCustomSelectOption(
      screen.getByRole("button", { name: "Type of param branch" }),
      "select"
    );
    expect(update).toHaveBeenLastCalledWith(
      `${P}.withParams`,
      expect.objectContaining({
        params: { branch: { description: "Branch", type: "select" } },
      })
    );

    fireEvent.change(screen.getByLabelText("New param name"), {
      target: { value: "target_dir" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add param" }));
    expect(update).toHaveBeenLastCalledWith(
      `${P}.withParams`,
      expect.objectContaining({
        params: { branch: withParams.params!.branch, target_dir: {} },
      })
    );

    fireEvent.click(screen.getByLabelText("Remove param branch"));
    const last = update.mock.calls[update.mock.calls.length - 1];
    expect(last[0]).toBe(`${P}.withParams`);
    expect(last[1].params).toBeUndefined();
  });

  it("refuses invalid and duplicate param names", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("withParams preset"));
    const input = screen.getByLabelText("New param name");
    for (const value of ["bad-name", "9x", "branch"]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Add param" }));
      expect(screen.getByRole("alert")).toBeTruthy();
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("opens an editable preset's step in the step editor and closes the drawer", () => {
    useEditorStore.getState().resetEditor();
    useUiStore.setState({ globalSettingsOpen: true });
    setup(SETTING_SCOPES.WORKSPACE);
    fireEvent.click(screen.getByLabelText("own preset"));
    fireEvent.click(screen.getByRole("button", { name: "Edit step" }));

    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: EDITOR_TARGET_KINDS.PRESET,
      source: SETTING_SCOPES.WORKSPACE,
      name: "own",
    });
    expect(useEditorStore.getState().originalPreset).toBe(own);
    expect(useEditorStore.getState().promptText).toBe("Check\nthe thing");
    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
  });

  it("offers no Edit step on built-ins", () => {
    setup();
    fireEvent.click(screen.getByLabelText("fix-tests preset"));
    expect(screen.queryByRole("button", { name: "Edit step" })).toBeNull();
  });

  it("resets by deleting each visible library entry, not the map", () => {
    const update = setup();
    fireEvent.click(screen.getByLabelText("Reset Step presets"));
    expect(update.mock.calls.map((c) => c[0]).sort()).toEqual(
      [`${P}.hidden`, `${P}.own`, `${P}.withParams`].sort()
    );
    expect(update.mock.calls.every((c) => c[1] === undefined)).toBe(true);
  });

  it("edits only the workspace library in workspace scope", () => {
    const update = setup(SETTING_SCOPES.WORKSPACE);
    expect(screen.getByText("user")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Delete preset own"));
    expect(update).toHaveBeenCalledWith(`${P}.own`, undefined);
  });
});
