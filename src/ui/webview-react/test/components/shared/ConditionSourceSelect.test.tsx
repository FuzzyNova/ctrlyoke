import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import { ConditionSourceSelect } from "@components/shared/ConditionSourceSelect";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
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

  it("lists a disabled No presets entry when the workflow has none", () => {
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
    expect(row).toHaveTextContent("This workflow has no condition presets");
  });

  it("names the field when presets exist but none fit", () => {
    renderSelect({
      conditions: { committed: conditions.committed! },
      site: CONDITION_USE_SITES.PRE_CONDITION,
    });
    open();
    expect(
      screen.getByText(
        "No preset in this workflow can be used as a pre-condition"
      )
    ).toBeInTheDocument();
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
