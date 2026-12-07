import { describe, expect, it, vi } from "vitest";
import {
  buildAddStepMenuItems,
  buildAddStepSubmenu,
  PRESET_SUBMENU_LABELS,
  type AddStepPresetMenu,
} from "@utils/addStepMenu";
import type {
  ContextMenuEntry,
  ContextMenuItem,
  ContextMenuSubmenu,
} from "@components/shared/ContextMenu";
import {
  STEP_PRESET_SOURCES,
  type StepPresetEntry,
} from "@root/types/StepPresetMaterializer";
import { STEP_TYPES } from "@/types/messages";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";

const entry = (
  name: string,
  preset: StepPresetEntry["preset"]
): StepPresetEntry => ({
  name,
  source: STEP_PRESET_SOURCES.USER,
  preset,
});

const promptPreset = entry("fix", {
  description: "Fix it",
  step: { prompt: "fix", harness: "claude-cli", model: "opus" },
});
const scriptPreset = entry("lint", {
  step: { type: STEP_TYPES.SCRIPT, script: "npm run lint" },
});
const workflowPreset = entry("child", {
  description: "A child",
  step: { type: STEP_TYPES.WORKFLOW, workflow: { steps: [{ prompt: "x" }] } },
});

function presetMenu(
  overrides: Partial<AddStepPresetMenu> = {}
): AddStepPresetMenu {
  return {
    presets: [],
    conditions: undefined,
    onAddPreset: vi.fn(),
    onAddConditionScript: vi.fn(),
    ...overrides,
  };
}

function build(menu?: AddStepPresetMenu, extra = {}) {
  return buildAddStepMenuItems({
    afterIndex: 2,
    disabled: false,
    onAddStep: vi.fn(),
    presetMenu: menu,
    ...extra,
  });
}

const submenus = (items: ContextMenuEntry[]) =>
  items.filter((i): i is ContextMenuSubmenu => "submenu" in i);

describe("buildAddStepMenuItems presets", () => {
  it("adds nothing without presets", () => {
    expect(build(presetMenu())).toHaveLength(3);
    expect(build(undefined)).toHaveLength(3);
  });

  it("adds a divider then only the non-empty submenus", () => {
    const items = build(presetMenu({ presets: [promptPreset] }));
    expect(items).toHaveLength(5);
    expect(items[3]).toEqual({ type: "divider" });
    expect(submenus(items).map((s) => s.label)).toEqual([
      PRESET_SUBMENU_LABELS.PROMPT,
    ]);
  });

  it("orders Prompt, Script and Workflow presets", () => {
    const items = build(
      presetMenu({ presets: [workflowPreset, scriptPreset, promptPreset] })
    );
    expect(submenus(items).map((s) => s.label)).toEqual([
      "Prompt presets",
      "Script presets",
      "Workflow presets",
    ]);
  });

  it("shows the description then harness and model as secondary text", () => {
    const onAddPreset = vi.fn();
    const [prompts] = submenus(
      build(
        presetMenu({ presets: [promptPreset, workflowPreset], onAddPreset })
      )
    );
    const row = prompts.submenu[0] as ContextMenuItem;
    expect(row.label).toBe("fix");
    expect(row.description).toBe("Fix it — claude-cli · opus");
    row.onClick();
    expect(onAddPreset).toHaveBeenCalledWith(promptPreset, 2);
  });

  it("lists the workflow's script-fitting condition presets under a heading", () => {
    const onAddConditionScript = vi.fn();
    const conditions: Record<string, ConditionPreset> = {
      anyGate: { usedAs: "any", script: "test -f a" },
      endOnly: { usedAs: "endCondition", script: "test -f b" },
    };
    const items = build(
      presetMenu({
        presets: [scriptPreset],
        conditions,
        onAddConditionScript,
      })
    );
    const [scripts] = submenus(items);
    expect(scripts.submenu).toHaveLength(3);
    expect((scripts.submenu[0] as ContextMenuItem).label).toBe("lint");
    expect(scripts.submenu[1]).toEqual({
      type: "heading",
      label: PRESET_SUBMENU_LABELS.CONDITIONS,
    });
    const gate = scripts.submenu[2] as ContextMenuItem;
    expect(gate.label).toBe("anyGate");
    gate.onClick();
    expect(onAddConditionScript).toHaveBeenCalledWith("anyGate", 2, undefined);
  });

  it("lists library `any` condition presets after the workflow's, carrying them in", () => {
    const onAddConditionScript = vi.fn();
    const libraryGate: ConditionPreset = { usedAs: "any", script: "make ok" };
    const items = build(
      presetMenu({
        conditions: {
          own: { usedAs: "any", script: "true" },
          // Shadows the library's `shadowed`, even though it doesn't fit.
          shadowed: { usedAs: "endCondition", script: "true" },
        },
        conditionLibrary: {
          libraryGate,
          shadowed: { usedAs: "any", script: "false" },
          own: { usedAs: "any", script: "false" },
          endOnly: { usedAs: "endCondition", script: "true" },
        },
        onAddConditionScript,
      })
    );
    const [scripts] = submenus(items);
    expect(scripts.label).toBe(PRESET_SUBMENU_LABELS.SCRIPT);
    const rows = scripts.submenu.slice(1) as ContextMenuItem[];
    expect(rows.map((r) => r.label)).toEqual(["own", "libraryGate"]);
    expect(rows[0].description).toBe("true");
    expect(rows[1].description).toBe("From your library · make ok");
    rows[0].onClick();
    expect(onAddConditionScript).toHaveBeenLastCalledWith("own", 2, undefined);
    rows[1].onClick();
    expect(onAddConditionScript).toHaveBeenLastCalledWith(
      "libraryGate",
      2,
      libraryGate
    );
  });

  it("offers Script presets for library condition presets alone", () => {
    const items = build(
      presetMenu({
        conditionLibrary: { gate: { usedAs: "any", script: "true" } },
      })
    );
    expect(submenus(items).map((s) => s.label)).toEqual([
      PRESET_SUBMENU_LABELS.SCRIPT,
    ]);
  });

  it("offers Script presets for condition presets alone, with no heading-less rows", () => {
    const items = build(
      presetMenu({
        conditions: { gate: { usedAs: "any", script: "true" } },
      })
    );
    const [scripts] = submenus(items);
    expect(scripts.label).toBe("Script presets");
    expect(scripts.submenu.map((e) => ("type" in e ? e.type : "row"))).toEqual([
      "heading",
      "row",
    ]);
  });

  it("hides Script presets when nothing fits", () => {
    const items = build(
      presetMenu({
        conditions: { endOnly: { usedAs: "endCondition", script: "true" } },
      })
    );
    expect(items).toHaveLength(3);
  });

  it("carries the disabled state and reason onto the submenus and every preset row", () => {
    const items = build(
      presetMenu({
        presets: [promptPreset, scriptPreset],
        conditions: { gate: { usedAs: "any", script: "true" } },
      }),
      { disabled: true, disabledTitle: "Read-only" }
    );
    for (const submenu of submenus(items)) {
      expect(submenu.disabled).toBe(true);
      expect(submenu.disabledTitle).toBe("Read-only");
      for (const row of submenu.submenu) {
        if ("type" in row) continue;
        expect(row.disabled).toBe(true);
        expect(row.disabledTitle).toBe("Read-only");
      }
    }
  });

  it("the Add step submenu form carries the preset submenus too", () => {
    const menu = buildAddStepSubmenu("Add step", {
      afterIndex: 0,
      disabled: false,
      onAddStep: vi.fn(),
      presetMenu: presetMenu({ presets: [promptPreset] }),
    });
    expect(submenus(menu.submenu)).toHaveLength(1);
  });
});

describe("buildAddStepMenuItems favorite workflows", () => {
  const withFile = {
    workflowKey: "wf-a",
    name: "Release",
    originalFile: "/repo/flows/release.ctrlyoke.yaml",
  };
  const draftOnly = { workflowKey: "wf-b", name: "Scratch" };

  const workflowSubmenu = (items: ContextMenuEntry[]) =>
    submenus(items).find((s) => s.label === PRESET_SUBMENU_LABELS.WORKFLOW);

  it("lists favorites after the workflow presets under a heading", () => {
    const onAddFavorite = vi.fn();
    const items = build(
      presetMenu({
        presets: [workflowPreset],
        favorites: [withFile, draftOnly],
        onAddFavorite,
      })
    );
    const sub = workflowSubmenu(items)!;
    expect(sub.submenu.map((e) => ("label" in e ? e.label : e.type))).toEqual([
      "child",
      PRESET_SUBMENU_LABELS.FAVORITES,
      "Release",
      "Scratch",
    ]);
    const [file, inline] = sub.submenu.slice(2) as ContextMenuItem[];
    expect(file.description).toBe("release.ctrlyoke.yaml");
    expect(inline.description).toMatch(/inline/i);
    file.onClick?.();
    expect(onAddFavorite).toHaveBeenCalledWith(withFile, 2);
  });

  it("shows the submenu for favorites alone, with no preset rows", () => {
    const sub = workflowSubmenu(
      build(presetMenu({ favorites: [draftOnly], onAddFavorite: vi.fn() }))
    )!;
    expect(sub.submenu.map((e) => ("label" in e ? e.label : e.type))).toEqual([
      PRESET_SUBMENU_LABELS.FAVORITES,
      "Scratch",
    ]);
  });

  it("hides the heading and the submenu when there are no favorites or presets", () => {
    const items = build(presetMenu({ favorites: [], onAddFavorite: vi.fn() }));
    expect(workflowSubmenu(items)).toBeUndefined();
    const withPreset = workflowSubmenu(
      build(
        presetMenu({
          presets: [workflowPreset],
          favorites: [],
          onAddFavorite: vi.fn(),
        })
      )
    )!;
    expect(withPreset.submenu).toHaveLength(1);
  });

  it("disables favorite rows with the same reason as the other rows", () => {
    const sub = workflowSubmenu(
      build(presetMenu({ favorites: [withFile], onAddFavorite: vi.fn() }), {
        disabled: true,
        disabledTitle: "Read-only",
      })
    )!;
    const row = sub.submenu.find(
      (e): e is ContextMenuItem => "label" in e && e.label === "Release"
    )!;
    expect(row.disabled).toBe(true);
    expect(row.disabledTitle).toBe("Read-only");
  });
});

describe("buildAddStepMenuItems Manage presets", () => {
  it("adds Manage presets… after a divider, even with no presets", () => {
    const onManagePresets = vi.fn();
    const items = build(presetMenu({ onManagePresets }), { disabled: true });
    const last = items[items.length - 1] as ContextMenuItem;
    expect(last.label).toBe("Manage presets…");
    expect(items[items.length - 2]).toEqual({ type: "divider" });
    // Opening settings stays available while step inserts are disabled.
    expect(last.disabled).toBe(false);
    last.onClick();
    expect(onManagePresets).toHaveBeenCalledTimes(1);
  });

  it("keeps a single divider between the preset submenus and Manage presets…", () => {
    const items = build(
      presetMenu({
        presets: [promptPreset],
        onManagePresets: vi.fn(),
      })
    );
    expect(items.filter((i) => !("label" in i))).toHaveLength(2);
    expect((items[items.length - 1] as ContextMenuItem).label).toBe(
      "Manage presets…"
    );
  });

  it("is omitted without a handler and appears in the context menu submenu", () => {
    expect(
      build(presetMenu()).some(
        (i) => "label" in i && i.label === "Manage presets…"
      )
    ).toBe(false);
    const menu = buildAddStepSubmenu("Add step", {
      afterIndex: 0,
      disabled: false,
      onAddStep: vi.fn(),
      presetMenu: presetMenu({ onManagePresets: vi.fn() }),
    });
    expect(
      menu.submenu.some((i) => "label" in i && i.label === "Manage presets…")
    ).toBe(true);
  });
});
