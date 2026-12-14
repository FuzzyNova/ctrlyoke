import { describe, expect, it } from "vitest";
import { HISTORY_EVENT_KINDS } from "@root/types/DashboardConstants";
import {
  EVENT_KIND_BADGES,
  EVENT_KIND_GROUP_BADGES,
  EVENT_KIND_OPTIONS,
} from "@utils/historyEventKindOptions";

describe("historyEventKindOptions", () => {
  it("lists every history event kind exactly once", () => {
    expect(EVENT_KIND_OPTIONS.map((option) => option.value).sort()).toEqual(
      Object.values(HISTORY_EVENT_KINDS).sort()
    );
  });

  it("colors every kind with its group's badge", () => {
    for (const option of EVENT_KIND_OPTIONS) {
      expect(option.badgeClassName).toBe(EVENT_KIND_GROUP_BADGES[option.group]);
      expect(EVENT_KIND_BADGES[option.value]).toBe(option.badgeClassName);
    }
  });

  it("uses theme chart colors, never status colors, and no red", () => {
    for (const badge of Object.values(EVENT_KIND_GROUP_BADGES)) {
      expect(badge).not.toMatch(/status-|charts-red|btn-/);
      expect(badge).toContain("text-foreground");
    }
  });
});
