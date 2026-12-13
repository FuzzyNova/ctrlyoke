import { describe, expect, it } from "vitest";
import {
  dropdownOptionRowClass,
  groupDropdownOptions,
} from "@utils/dropdownUtils";

describe("dropdownOptionRowClass", () => {
  const classes = (state: Parameters<typeof dropdownOptionRowClass>[0]) =>
    dropdownOptionRowClass(state).split(" ");

  it("gives every state the shared row class", () => {
    for (const state of [
      {},
      { selected: true },
      { disabled: true },
      { hidden: true },
      { active: true },
    ]) {
      expect(classes(state)).toContain("cy-dropdown-row");
    }
  });

  it("marks selected, disabled and active rows", () => {
    expect(classes({ selected: true })).toContain("cy-dropdown-row-selected");
    expect(classes({ disabled: true })).toContain("cy-dropdown-row-disabled");
    expect(classes({ disabled: true })).not.toContain("cursor-pointer");
    expect(classes({ active: true })).toContain("cy-dropdown-row-active");
    expect(classes({})).not.toContain("cy-dropdown-row-active");
  });

  it("shows a selected row as selected even when it is disabled", () => {
    const row = classes({ selected: true, disabled: true });
    expect(row).toContain("cy-dropdown-row-selected");
    expect(row).not.toContain("cy-dropdown-row-disabled");
  });
});

describe("groupDropdownOptions", () => {
  it("splits options into runs of one group and keeps flat indexes", () => {
    const segments = groupDropdownOptions([
      { id: "a" },
      { id: "b", group: "G" },
      { id: "c", group: "G" },
      { id: "d", group: "H" },
      { id: "e", group: "G" },
    ]);
    expect(
      segments.map((segment) => ({
        group: segment.group,
        indexes: segment.items.map((item) => item.index),
      }))
    ).toEqual([
      { group: undefined, indexes: [0] },
      { group: "G", indexes: [1, 2] },
      { group: "H", indexes: [3] },
      { group: "G", indexes: [4] },
    ]);
  });

  it("returns no segments for no options", () => {
    expect(groupDropdownOptions([])).toEqual([]);
  });
});
