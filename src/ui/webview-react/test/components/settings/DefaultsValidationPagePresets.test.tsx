import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DefaultsValidationPage } from "@components/settings/defaults/DefaultsValidationPage";
import { SETTING_SCOPES } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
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
    sources: {},
    isMultiRoot: false,
  };
  render(
    <DefaultsValidationPage
      settings={settings}
      activeScope={options.scope ?? SETTING_SCOPES.WORKSPACE}
      onUpdate={onUpdate}
      onReset={() => undefined}
    />
  );
  return onUpdate;
}

describe("DefaultsValidationPage condition presets card", () => {
  for (const scope of ["user", "workspace"] as const) {
    it(`keeps ${scope} edits and defaults scoped`, () => {
      const onUpdate = renderPage({
        scope,
        library: { typecheck },
        otherLibrary: { other: typecheck },
        defaultNames: ["typecheck"],
      });
      expect(screen.queryByLabelText("Delete preset other")).toBeNull();
      fireEvent.change(screen.getByLabelText("New preset name"), {
        target: { value: "lint" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Add preset" }));
      expect(Object.keys(onUpdate.mock.calls[0][1])).toEqual([
        "typecheck",
        "lint",
      ]);
      onUpdate.mockClear();
      fireEvent.click(
        screen.getByLabelText("Use other as a default for new workflows")
      );
      expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
        "typecheck",
        "other",
      ]);
      onUpdate.mockClear();
      fireEvent.click(screen.getByLabelText("Delete preset typecheck"));
      expect(onUpdate).toHaveBeenCalledWith(
        SETTING_PATHS.CONDITION_PRESETS,
        {}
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
      "global-condition-presets-row-typecheck",
    ]);
    expect(screen.queryByLabelText("Delete preset committed")).toBeNull();
    expect(screen.getByLabelText("Delete preset typecheck")).toBeTruthy();
    expect(rows[0].textContent).not.toContain("unused");
  });

  it("duplicates a built-in into the library under a unique name", () => {
    const onUpdate = renderPage();
    fireEvent.click(screen.getByLabelText("Duplicate preset committed"));
    const [path, written] = onUpdate.mock.calls[0] as [
      string,
      Record<string, ConditionPreset>,
    ];
    expect(path).toBe(SETTING_PATHS.CONDITION_PRESETS);
    expect(Object.keys(written)).toEqual(["committedCopy"]);
    expect(written.committedCopy.script).toContain("git status");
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
    expect(path).toBe(SETTING_PATHS.CONDITION_PRESETS);
    expect(Object.keys(written)).toEqual(["typecheck", "lint"]);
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
      ([path]) => path === SETTING_PATHS.CONDITION_PRESETS
    );
    expect(
      (edit?.[1] as Record<string, ConditionPreset>).typecheck.script
    ).toBe("npm run tsc");

    onUpdate.mockClear();
    fireEvent.click(screen.getByLabelText("Delete preset typecheck"));
    expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.CONDITION_PRESETS, {});
  });

  it("toggles a preset in defaults.conditions", () => {
    const onUpdate = renderPage({
      library: { typecheck },
      defaultNames: ["typecheck"],
    });
    const committedBox = screen.getByLabelText(
      "Use committed as a default for new workflows"
    ) as HTMLInputElement;
    expect(committedBox.checked).toBe(false);
    fireEvent.click(committedBox);
    expect(onUpdate).toHaveBeenCalledWith(SETTING_PATHS.DEFAULTS_CONDITIONS, [
      "typecheck",
      "committed",
    ]);

    onUpdate.mockClear();
    fireEvent.click(
      screen.getByLabelText("Use typecheck as a default for new workflows")
    );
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
