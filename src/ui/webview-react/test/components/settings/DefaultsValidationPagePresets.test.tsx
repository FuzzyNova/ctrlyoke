import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DefaultsValidationPage } from "@components/settings/defaults/DefaultsValidationPage";
import { ConditionPresetsCard } from "@components/settings/defaults/ConditionPresetsCard";
import { SETTING_SCOPES } from "@/types/messages";
import { useUiStore } from "@store/uiStore";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  type CtrlYokeGlobalSettings,
} from "@root/types/CtrlYokeSettings";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { SettingsLayerContext } from "@components/settings/SettingsLayerContext";
import { buildScopeSettingsView } from "@components/settings/settingsLayerView";
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_USED_AS,
  SETTING_PATHS,
} from "@root/types/DashboardConstants";

const narrowState = vi.hoisted(() => ({ value: true }));

vi.mock("@hooks/useElementNarrow", () => ({
  useElementNarrow: () => [() => undefined, narrowState.value] as const,
}));

// The condition editors are covered by their own tests; the page-level
// default cards render them too, so a stub keeps this file about the card.
vi.mock("@components/shared/ScriptConditionEditor", () => ({
  ScriptConditionEditor: ({
    idPrefix,
    value,
    onChange,
  }: {
    idPrefix?: string;
    value: Record<string, unknown> | null;
    onChange: (next: Record<string, unknown>) => void;
  }) => (
    <button
      type="button"
      data-testid={`stub-editor-${idPrefix}`}
      onClick={() => onChange({ ...value, script: "npm run tsc" })}
    >
      edit script
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  narrowState.value = true;
});

const typecheck: ConditionPreset = {
  usedAs: CONDITION_PRESET_USED_AS.ANY,
  script: "npm run typecheck",
  onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
};

function renderPage(
  options: {
    library?: Record<string, ConditionPreset>;
    defaultNames?: string[];
    otherLibrary?: Record<string, ConditionPreset>;
    scope?: "user" | "workspace";
    endCondition?: CtrlYokeGlobalSettings["defaults"]["endCondition"];
    preCondition?: CtrlYokeGlobalSettings["defaults"]["preCondition"];
    inherited?: boolean;
  } = {}
) {
  const onUpdate = vi.fn();
  const settings: FullGlobalSettings = {
    settings: {
      ...CTRLYOKE_SETTINGS_DEFAULTS,
      conditionPresets: options.library ?? {},
      defaults: {
        ...CTRLYOKE_SETTINGS_DEFAULTS.defaults,
        conditions: options.defaultNames ?? [],
        endCondition: options.endCondition ?? null,
        preCondition: options.preCondition ?? null,
      },
    },
    conditionPresetsByScope: {
      [options.scope ?? "workspace"]: options.library ?? {},
      [options.scope === "user" ? "workspace" : "user"]:
        options.otherLibrary ?? {},
    } as NonNullable<FullGlobalSettings["conditionPresetsByScope"]>,
    defaultConditionsByScope: {
      user: [],
      workspace: [],
      [options.scope ?? "workspace"]: options.defaultNames ?? [],
    },
    sources: {
      [SETTING_PATHS.CONDITION_PRESETS]:
        options.scope ?? SETTING_SCOPES.WORKSPACE,
    },
    isMultiRoot: false,
  };
  const pageProps = {
    settings: options.inherited
      ? buildScopeSettingsView(
          {
            ...settings,
            settingsByScope: {
              user: {
                defaults: { conditions: ["typecheck"] },
                conditionPresets: { typecheck },
              },
              workspace: {
                conditionPresets: options.library ?? {},
                defaults: {},
              },
            },
          },
          SETTING_SCOPES.WORKSPACE
        )
      : settings,
    activeScope: options.scope ?? SETTING_SCOPES.WORKSPACE,
    onUpdate,
    onReset: () => undefined,
  };
  // The default cards live on Validation; the library card on Definitions.
  render(
    <SettingsLayerContext.Provider
      value={{
        full: options.inherited
          ? {
              ...settings,
              settingsByScope: {
                user: {
                  defaults: { conditions: ["typecheck"] },
                  conditionPresets: { typecheck },
                },
                workspace: {
                  conditionPresets: options.library ?? {},
                  defaults: {},
                },
              },
            }
          : settings,
        activeScope: options.scope ?? SETTING_SCOPES.WORKSPACE,
        setActiveScope: vi.fn(),
      }}
    >
      <>
        <DefaultsValidationPage {...pageProps} />
        <ConditionPresetsCard {...pageProps} />
      </>
    </SettingsLayerContext.Provider>
  );
  return onUpdate;
}

describe("DefaultsValidationPage condition presets card", () => {
  it("shows and preserves inherited workspace defaults on the first toggle", () => {
    const onUpdate = renderPage({
      inherited: true,
      library: { typecheck },
      otherLibrary: { other: typecheck },
    });
    const checkboxes = screen.getAllByLabelText(
      "Add typecheck to new workflows"
    );
    expect(checkboxes.every((box) => (box as HTMLInputElement).checked)).toBe(
      true
    );
    fireEvent.click(screen.getAllByLabelText("Add other to new workflows")[0]);
    expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
      "typecheck",
      "other",
    ]);
  });
  it("resets visible library entries individually", () => {
    const onUpdate = renderPage({ library: { typecheck } });
    fireEvent.click(screen.getByLabelText("Reset Condition Presets"));
    expect(onUpdate).toHaveBeenCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.typecheck`,
      undefined
    );
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
  for (const scope of ["user", "workspace"] as const) {
    it(`keeps ${scope} edits and defaults scoped`, () => {
      const onUpdate = renderPage({
        scope,
        library: { typecheck },
        otherLibrary: { other: typecheck },
        defaultNames: ["typecheck"],
      });
      fireEvent.change(screen.getByLabelText("New preset name"), {
        target: { value: "lint" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
      expect(onUpdate.mock.calls[0][0]).toBe(
        `${SETTING_PATHS.CONDITION_PRESETS}.lint`
      );
      onUpdate.mockClear();
      fireEvent.click(screen.getByLabelText("Add other to new workflows"));
      expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
        "typecheck",
        "other",
      ]);
      onUpdate.mockClear();
      fireEvent.click(screen.getByLabelText("Delete preset typecheck"));
      expect(onUpdate).toHaveBeenCalledWith(
        `${SETTING_PATHS.CONDITION_PRESETS}.typecheck`,
        undefined
      );
      onUpdate.mockClear();
      fireEvent.click(screen.getByLabelText("Delete preset other"));
      expect(onUpdate).toHaveBeenCalledWith(
        `${SETTING_PATHS.CONDITION_PRESETS}.other`,
        undefined,
        scope === "user" ? "workspace" : "user"
      );
    });
  }

  it("deduplicates defaults when renaming to an already selected unknown name", () => {
    const onUpdate = renderPage({
      library: { typecheck },
      defaultNames: ["typecheck", "lint"],
    });
    fireEvent.click(screen.getByRole("button", { name: "typecheck preset" }));
    const input = screen.getByLabelText("Name");
    fireEvent.change(input, { target: { value: "lint" } });
    fireEvent.blur(input);
    expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
      "lint",
    ]);
  });

  it("lists built-ins first, read-only, with Duplicate and no use counts", () => {
    renderPage({ library: { typecheck } });
    const rows = screen.getAllByTestId(/^global-condition-presets-row-/);
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "global-condition-presets-row-committed",
      "global-condition-presets-row-made-commits",
      "global-condition-presets-row-clean-tree",
      "global-condition-presets-row-no-git-operation",
      "global-condition-presets-row-no-conflict-markers",
      "global-condition-presets-row-typecheck",
    ]);
    expect(screen.queryByLabelText("Delete preset committed")).toBeNull();
    expect(screen.getByLabelText("Delete preset typecheck")).toBeTruthy();
    expect(rows[0].textContent).not.toContain("unused");
  });

  it("shows a library preset named like a built-in once, as an editable row", () => {
    const onUpdate = renderPage({
      library: {
        "made-commits": {
          usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
          script: "my-check.sh",
        },
      },
    });
    const rows = screen.getAllByTestId(/^global-condition-presets-row-/);
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "global-condition-presets-row-committed",
      "global-condition-presets-row-made-commits",
      "global-condition-presets-row-clean-tree",
      "global-condition-presets-row-no-git-operation",
      "global-condition-presets-row-no-conflict-markers",
    ]);
    // The library's row is editable and deletable; the other built-ins aren't.
    expect(screen.getByLabelText("Delete preset made-commits")).toBeTruthy();
    for (const name of [
      "committed",
      "clean-tree",
      "no-git-operation",
      "no-conflict-markers",
    ]) {
      expect(screen.queryByLabelText(`Delete preset ${name}`)).toBeNull();
      expect(screen.getByLabelText(`Duplicate preset ${name}`)).toBeTruthy();
    }
    fireEvent.click(
      screen.getByRole("button", { name: "made-commits preset" })
    );
    fireEvent.click(
      screen.getByTestId("stub-editor-global-condition-presets-made-commits")
    );
    const edit = onUpdate.mock.calls.find(
      ([path]) => path === `${SETTING_PATHS.CONDITION_PRESETS}.made-commits`
    );
    expect((edit?.[1] as ConditionPreset).script).toBe("npm run tsc");
    onUpdate.mockClear();
    fireEvent.click(screen.getByLabelText("Delete preset made-commits"));
    expect(onUpdate).toHaveBeenCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.made-commits`,
      undefined
    );
  });

  it("duplicates a built-in into the library under a unique name", () => {
    const onUpdate = renderPage();
    fireEvent.click(screen.getByLabelText("Duplicate preset committed"));
    const [path, written] = onUpdate.mock.calls[0] as [string, ConditionPreset];
    expect(path).toBe(`${SETTING_PATHS.CONDITION_PRESETS}.committedCopy`);
    expect(written.script).toContain("git status");
  });

  it("adds a library preset without writing built-ins", () => {
    const onUpdate = renderPage({ library: { typecheck } });
    fireEvent.change(screen.getByLabelText("New preset name"), {
      target: { value: "lint" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    const [path, written] = onUpdate.mock.calls[0] as [
      string,
      Record<string, ConditionPreset>,
    ];
    expect(path).toBe(`${SETTING_PATHS.CONDITION_PRESETS}.lint`);
    expect(written).toBeDefined();
  });

  it("rejects a name that is a built-in", () => {
    const onUpdate = renderPage();
    fireEvent.change(screen.getByLabelText("New preset name"), {
      target: { value: "committed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByText(/already exists/)).toBeTruthy();
  });

  it("edits and deletes a library preset", () => {
    const onUpdate = renderPage({ library: { typecheck } });
    fireEvent.click(screen.getByRole("button", { name: "typecheck preset" }));
    fireEvent.click(
      screen.getByTestId("stub-editor-global-condition-presets-typecheck")
    );
    const edit = onUpdate.mock.calls.find(
      ([path]) => path === `${SETTING_PATHS.CONDITION_PRESETS}.typecheck`
    );
    expect((edit?.[1] as ConditionPreset).script).toBe("npm run tsc");

    onUpdate.mockClear();
    fireEvent.click(screen.getByLabelText("Delete preset typecheck"));
    expect(onUpdate).toHaveBeenCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.typecheck`,
      undefined
    );
  });

  it("toggles a preset in defaults.conditions", () => {
    const onUpdate = renderPage({
      library: { typecheck },
      defaultNames: ["typecheck"],
    });
    const committedBox = screen.getByLabelText(
      "Add committed to new workflows"
    ) as HTMLInputElement;
    expect(committedBox.checked).toBe(false);
    fireEvent.click(committedBox);
    expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
      "typecheck",
      "committed",
    ]);

    onUpdate.mockClear();
    fireEvent.click(screen.getByLabelText("Add typecheck to new workflows"));
    expect(onUpdate).toHaveBeenCalledWith(
      SETTING_PATHS.DEFAULTS_CONDITIONS,
      []
    );
  });

  it("shows an unknown default name as a warning and removes it", () => {
    const onUpdate = renderPage({ defaultNames: ["gone", "committed"] });
    expect(screen.getByText(/Unknown preset 'gone' is ignored/)).toBeTruthy();
    expect(screen.queryByText(/Unknown preset 'committed'/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Remove unknown preset gone"));
    expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
      "committed",
    ]);
  });

  it("uses the accordion when narrow and list-beside-editor when wide", () => {
    renderPage({ library: { typecheck } });
    expect(
      screen.queryByTestId("global-condition-presets-wide-layout")
    ).toBeNull();
    cleanup();

    narrowState.value = false;
    renderPage({ library: { typecheck } });
    expect(
      screen.getByTestId("global-condition-presets-wide-layout")
    ).toBeTruthy();
    expect(screen.getByTestId("global-condition-presets-editor")).toBeTruthy();
  });
});

describe("DefaultsValidationPage default conditions", () => {
  function options(label: string): string[] {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^${label}, property`) })
    );
    const names = within(screen.getByRole("listbox"))
      .getAllByRole("button")
      .map((button) => button.textContent?.trim() ?? "");
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    return names;
  }

  function choose(label: string, option: string): void {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^${label}, property`) })
    );
    const row = within(screen.getByRole("listbox"))
      .getAllByRole("button")
      .find((button) => button.textContent?.trim().startsWith(option));
    if (!row) throw new Error(`Missing option ${option}`);
    fireEvent.click(row);
  }

  it("lists None, the built-in and library presets that fit, and Custom", () => {
    renderPage({ library: { typecheck } });
    const end = options("Default End Condition");
    expect(end[0]).toMatch(/^None/);
    expect(end.some((o) => o.startsWith("committed"))).toBe(true);
    expect(end.some((o) => o.startsWith("typecheck"))).toBe(true);
    expect(end[end.length - 1]).toMatch(/^Custom/);
    // committed is an end-condition preset, so it can't be a pre-condition.
    const pre = options("Default Pre-Condition");
    expect(pre.some((o) => o.startsWith("committed"))).toBe(false);
    expect(pre.some((o) => o.startsWith("typecheck"))).toBe(true);
  });

  it("stores a preset as a reference, Custom as a blank condition and None as null", () => {
    const onUpdate = renderPage({ library: { typecheck } });
    choose("Default End Condition", "committed");
    expect(onUpdate).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_END_CONDITION,
      { use: "committed" }
    );
    choose("Default Pre-Condition", "typecheck");
    expect(onUpdate).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_PRE_CONDITION,
      { use: "typecheck" }
    );
    choose("Default Pre-Condition", "Custom");
    expect(onUpdate).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_PRE_CONDITION,
      { script: "", onFail: CONDITION_ACTIONS.SKIP_PROMPT }
    );
    choose("Default End Condition", "Custom");
    expect(onUpdate).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_END_CONDITION,
      { script: "" }
    );
  });

  it("shows a reference's summary, and Edit preset goes to the presets card", () => {
    const onUpdate = renderPage({
      endCondition: { use: "committed" },
      preCondition: { script: "true", onFail: CONDITION_ACTIONS.SKIP_PROMPT },
    });
    expect(
      screen.getByTestId("global-default-end-preset-summary")
    ).toBeInTheDocument();
    expect(screen.getByTestId("stub-editor-global-default-pre")).toBeTruthy();
    expect(screen.queryByTestId("stub-editor-global-default-end")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Edit preset/ }));
    expect(useUiStore.getState().globalSettingsRevealRequest?.id).toBe(
      "landmark:definitions.conditionPresets"
    );
    choose("Default End Condition", "None");
    expect(onUpdate).toHaveBeenLastCalledWith(
      SETTING_PATHS.DEFAULTS_END_CONDITION,
      null
    );
  });

  it("keeps a reference to a missing preset and warns", () => {
    renderPage({ endCondition: { use: "gone" } });
    expect(screen.getByText(/'gone'/)).toBeInTheDocument();
  });

  it("toggles mcp on a row in the scope that holds it; built-in rows are read-only", () => {
    const onUpdate = renderPage({
      library: { typecheck },
      otherLibrary: { other: typecheck },
    });
    fireEvent.click(screen.getByRole("button", { name: "typecheck preset" }));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for typecheck")
    );
    expect(onUpdate).toHaveBeenCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.typecheck`,
      { ...typecheck, mcp: false }
    );
    fireEvent.click(screen.getByRole("button", { name: "committed preset" }));
    expect(
      screen.getByLabelText("Available to agents (MCP) for committed")
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "other preset" }));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for other")
    );
    expect(onUpdate).toHaveBeenLastCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.other`,
      { ...typecheck, mcp: false },
      "user"
    );
  });

  it("renames an other-scope row in its own scope and moves that scope's default", () => {
    const onUpdate = renderPage({
      library: { typecheck },
      otherLibrary: { other: typecheck },
    });
    fireEvent.click(screen.getByRole("button", { name: "other preset" }));
    const name = screen.getByLabelText("Name", {
      selector: "#global-condition-presets-other-name",
    });
    fireEvent.change(name, { target: { value: "renamed" } });
    fireEvent.blur(name);
    expect(onUpdate).toHaveBeenCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.renamed`,
      typecheck,
      "user"
    );
    expect(onUpdate).toHaveBeenCalledWith(
      `${SETTING_PATHS.CONDITION_PRESETS}.other`,
      undefined,
      "user"
    );
    fireEvent.change(name, { target: { value: "typecheck" } });
    fireEvent.blur(name);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });
});
