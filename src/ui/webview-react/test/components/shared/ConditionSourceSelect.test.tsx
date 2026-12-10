import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import { ConditionSourceSelect } from "@components/shared/ConditionSourceSelect";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";
import { settingsConditionLibrary } from "@root/types/SettingsDefaultConditions";
import {
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
} from "@root/types/DashboardConstants";
import {
  CONDITION_SOURCE_KINDS,
  type ConditionSource,
} from "@utils/conditionPresetUi";

const conditions: Record<string, ConditionPreset> = {
  committed: {
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "git status --porcelain",
  },
  cleanTree: {
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: "git status --porcelain",
  },
};

afterEach(cleanup);

function renderSelect(
  props: Partial<React.ComponentProps<typeof ConditionSourceSelect>> = {}
) {
  const onChange = vi.fn();
  const utils = render(
    <ConditionSourceSelect
      id="sel"
      schemaPath="endCondition"
      triggerAriaLabel="End Condition"
      site={CONDITION_USE_SITES.END_CONDITION}
      conditions={conditions}
      value={{ kind: CONDITION_SOURCE_KINDS.INHERIT }}
      onChange={onChange}
      inheritLabel="Inherit (committed)"
      {...props}
    />
  );
  return { onChange, ...utils };
}

function open(): void {
  fireEvent.click(screen.getByRole("button", { name: /End Condition/ }));
}

function optionRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}]`
    )
  );
}

function optionLabels(): string[] {
  return optionRows().map(
    (row) => row.querySelector(".truncate")?.textContent ?? ""
  );
}

describe("ConditionSourceSelect", () => {
  it("lists Inherit, None, the fitting presets and Custom, in that order", () => {
    renderSelect();
    open();
    const labels = optionLabels();
    expect(labels[0]).toBe("Inherit (committed)");
    expect(labels[1]).toContain("None");
    expect(labels[2]).toContain("committed");
    expect(labels[3]).toContain("Custom");
    expect(labels.some((label) => label.includes("cleanTree"))).toBe(false);
  });

  it("filters presets by the use site", () => {
    renderSelect({
      schemaPath: "preCondition",
      triggerAriaLabel: "End Condition",
      site: CONDITION_USE_SITES.PRE_CONDITION,
    });
    open();
    const labels = optionLabels();
    expect(labels.some((label) => label.includes("cleanTree"))).toBe(true);
    expect(labels).not.toContain("committed");
  });

  it("lets the caller drop the Inherit, None and Custom entries", () => {
    renderSelect({
      inheritLabel: undefined,
      allowNone: false,
      allowCustom: false,
    });
    open();
    expect(optionLabels()).toEqual(["committed"]);
  });

  it("reports a preset source when a preset is chosen", () => {
    const { onChange } = renderSelect();
    open();
    fireEvent.click(
      optionRows()
        .find(
          (row) =>
            row.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) ===
            "preset:committed"
        )!
        .querySelector("button")!
    );
    expect(onChange).toHaveBeenCalledWith({
      kind: CONDITION_SOURCE_KINDS.PRESET,
      name: "committed",
    } satisfies ConditionSource);
  });

  it("lists a disabled No presets entry when no preset exists", () => {
    renderSelect({ conditions: {} });
    expect(screen.queryByText("No presets")).toBeNull();
    open();
    expect(optionLabels()).toEqual([
      "Inherit (committed)",
      expect.stringContaining("None"),
      "No presets",
      expect.stringContaining("Custom"),
    ]);
    const row = optionRows()[2]!;
    expect(row.querySelector("button")).toBeDisabled();
    expect(row).toHaveTextContent(
      "No condition preset can be used as an end condition"
    );
  });

  it("names the field when no preset fits", () => {
    renderSelect({
      conditions: { committed: conditions.committed! },
      site: CONDITION_USE_SITES.PRE_CONDITION,
    });
    open();
    expect(
      screen.getByText("No condition preset can be used as a pre-condition")
    ).toBeInTheDocument();
  });

  describe("library presets", () => {
    const library: Record<string, ConditionPreset> = {
      committed: conditions.committed!,
      fromLib: {
        usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
        script: "npm test",
      },
      libPre: {
        usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
        script: "true",
      },
    };

    it("lists the workflow's presets, then library and built-in ones with their source", () => {
      renderSelect({ library });
      open();
      const rows = optionRows();
      const labels = optionLabels();
      const committed = labels.findIndex((l) => l.startsWith("committed"));
      const lib = labels.findIndex((l) => l.startsWith("fromLib"));
      expect(committed).toBeGreaterThan(-1);
      expect(lib).toBeGreaterThan(committed);
      expect(labels.some((l) => l.startsWith("libPre"))).toBe(false);
      // The workflow's own `committed` shadows the library's.
      expect(labels.filter((l) => l.startsWith("committed"))).toHaveLength(1);
      expect(rows[committed]).not.toHaveTextContent("From your library");
      expect(rows[lib]).toHaveTextContent("From your library · npm test");
    });

    it("reports a library preset as a preset source", () => {
      const { onChange } = renderSelect({ library });
      open();
      fireEvent.click(
        optionRows()
          .find(
            (row) =>
              row.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) ===
              "preset:fromLib"
          )!
          .querySelector("button")!
      );
      expect(onChange).toHaveBeenCalledWith({
        kind: CONDITION_SOURCE_KINDS.PRESET,
        name: "fromLib",
      } satisfies ConditionSource);
    });

    it("labels a built-in preset as built-in", () => {
      renderSelect({
        conditions: {},
        library: { committed: BUILT_IN_CONDITION_PRESETS.committed! },
      });
      open();
      const row = optionRows().find(
        (r) =>
          r.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) === "preset:committed"
      )!;
      expect(row).toHaveTextContent("Built-in");
    });

    it("labels a library preset that replaces a built-in as the library's", () => {
      renderSelect({
        conditions: {},
        library: settingsConditionLibrary({
          committed: conditions.committed!,
        }),
      });
      open();
      const row = optionRows().find(
        (r) =>
          r.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) === "preset:committed"
      )!;
      expect(row).toHaveTextContent("From your library");
    });

    it("offers a library preset named like a new built-in once, as the library's", () => {
      const { onChange } = renderSelect({
        conditions: {},
        library: settingsConditionLibrary({
          "made-commits": {
            usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
            script: "my-check.sh",
          },
        }),
      });
      open();
      const rows = optionRows().filter(
        (r) =>
          r.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) ===
          "preset:made-commits"
      );
      expect(rows).toHaveLength(1);
      expect(
        optionLabels().filter((l) => l.startsWith("made-commits"))
      ).toHaveLength(1);
      expect(rows[0]).toHaveTextContent("From your library · my-check.sh");
      expect(rows[0]).not.toHaveTextContent("Built-in");
      // The other built-ins stay offered as built-ins.
      expect(optionLabels().some((l) => l.startsWith("committed"))).toBe(true);
      fireEvent.click(rows[0]!.querySelector("button")!);
      expect(onChange).toHaveBeenCalledWith({
        kind: CONDITION_SOURCE_KINDS.PRESET,
        name: "made-commits",
      } satisfies ConditionSource);
    });

    it("selects a picked library preset without a duplicate or a crash", () => {
      renderSelect({
        conditions: {},
        library,
        value: { kind: CONDITION_SOURCE_KINDS.PRESET, name: "fromLib" },
      });
      // Not defined in the workflow yet: the shared warning, until it is copied.
      expect(
        screen.getByText(
          "Preset 'fromLib' isn't defined in this workflow. Choose it again to copy it back in"
        )
      ).toBeInTheDocument();
      open();
      expect(
        optionLabels().filter((l) => l.startsWith("fromLib"))
      ).toHaveLength(1);
    });
  });

  describe("Manage presets…", () => {
    it("is offered, and acts without changing the source, while no preset fits", () => {
      const onManagePresets = vi.fn();
      const { onChange } = renderSelect({
        conditions: {},
        site: CONDITION_USE_SITES.PRE_CONDITION,
        onManagePresets,
      });
      open();
      const row = optionRows().find(
        (r) => r.querySelector(".truncate")?.textContent === "Manage presets…"
      )!;
      fireEvent.click(row.querySelector("button")!);
      expect(onManagePresets).toHaveBeenCalledTimes(1);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("is absent when a preset fits or no action is given", () => {
      renderSelect({ onManagePresets: vi.fn() });
      open();
      expect(optionLabels()).not.toContain("Manage presets…");
      cleanup();
      renderSelect({ conditions: {} });
      open();
      expect(optionLabels()).not.toContain("Manage presets…");
    });
  });

  it("shows a missing preset under its own name with the shared warning", () => {
    renderSelect({
      value: { kind: CONDITION_SOURCE_KINDS.PRESET, name: "ghost" },
    });
    expect(
      screen.getByText("Preset 'ghost' isn't defined in this workflow")
    ).toBeInTheDocument();
    open();
    expect(optionLabels().some((label) => label.startsWith("ghost"))).toBe(
      true
    );
  });

  it("warns when the preset exists but doesn't fit the field", () => {
    renderSelect({
      schemaPath: "preCondition",
      site: CONDITION_USE_SITES.PRE_CONDITION,
      value: { kind: CONDITION_SOURCE_KINDS.PRESET, name: "committed" },
    });
    expect(
      screen.getByText("Preset 'committed' can't be used as a pre-condition")
    ).toBeInTheDocument();
  });

  it("shows no warning for a fitting preset", () => {
    renderSelect({
      value: { kind: CONDITION_SOURCE_KINDS.PRESET, name: "committed" },
    });
    expect(screen.queryByText(/isn't defined|can't be used/)).toBeNull();
  });
});
