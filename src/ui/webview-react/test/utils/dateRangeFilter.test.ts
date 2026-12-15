import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DATE_RANGE_FILTER,
  applyDateRangeBound,
  applyDateRangePreset,
  formatDateRangeLabel,
  getDateEndMs,
  getDatePresetRange,
  getDateStartMs,
} from "@utils/dateRangeFilter";

describe("getDatePresetRange", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2024, 1, 15, 12, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the last seven days", () => {
    expect(getDatePresetRange("last7")).toEqual({
      from: "2024-02-09",
      to: "2024-02-15",
    });
  });

  it("returns the last thirty days", () => {
    expect(getDatePresetRange("last30")).toEqual({
      from: "2024-01-17",
      to: "2024-02-15",
    });
  });

  it("returns the previous calendar month", () => {
    expect(getDatePresetRange("lastMonth")).toEqual({
      from: "2024-01-01",
      to: "2024-01-31",
    });
  });
});

describe("date range epoch conversions", () => {
  it("uses the start and end of the selected dates", () => {
    expect(getDateStartMs("2024-02-15")).toBe(
      new Date("2024-02-15T00:00:00").getTime()
    );
    expect(getDateEndMs("2024-02-15")).toBe(
      new Date("2024-02-15T23:59:59.999").getTime()
    );
  });

  it("returns null for empty or malformed dates", () => {
    expect(getDateStartMs("")).toBeNull();
    expect(getDateEndMs("")).toBeNull();
    expect(getDateStartMs("not-a-date")).toBeNull();
    expect(getDateEndMs("not-a-date")).toBeNull();
  });
});

describe("applyDateRangePreset", () => {
  const custom = { preset: "custom", from: "2024-01-01", to: "" } as const;

  it("clears the dates for Any time", () => {
    expect(applyDateRangePreset(custom, "all")).toEqual(
      DEFAULT_DATE_RANGE_FILTER
    );
  });

  it("keeps the current dates when switching to Custom", () => {
    expect(
      applyDateRangePreset({ preset: "last7", from: "a", to: "b" }, "custom")
    ).toEqual({ preset: "custom", from: "a", to: "b" });
  });
});

describe("applyDateRangeBound", () => {
  it("falls back to Any time once the last date is cleared", () => {
    expect(
      applyDateRangeBound(
        { preset: "custom", from: "2024-01-01", to: "" },
        "from",
        ""
      )
    ).toEqual({ preset: "all", from: "", to: "" });
  });

  it("switches to Custom when either end is set", () => {
    expect(
      applyDateRangeBound(DEFAULT_DATE_RANGE_FILTER, "to", "2024-02-01")
    ).toEqual({ preset: "custom", from: "", to: "2024-02-01" });
  });
});

describe("formatDateRangeLabel", () => {
  it("names a preset", () => {
    expect(formatDateRangeLabel(DEFAULT_DATE_RANGE_FILTER)).toBe("Any time");
    expect(formatDateRangeLabel({ preset: "last30", from: "x", to: "y" })).toBe(
      "Last 30 days"
    );
  });

  it("shows a custom range's dates, open ends included", () => {
    const both = formatDateRangeLabel({
      preset: "custom",
      from: "2024-01-05",
      to: "2024-02-10",
    });
    expect(both).toMatch(/Jan.*5.*–.*Feb.*10/);
    expect(
      formatDateRangeLabel({ preset: "custom", from: "2024-01-05", to: "" })
    ).toMatch(/^From Jan/);
    expect(
      formatDateRangeLabel({ preset: "custom", from: "", to: "2024-02-10" })
    ).toMatch(/^Until Feb/);
    expect(formatDateRangeLabel({ preset: "custom", from: "", to: "" })).toBe(
      "Custom range"
    );
  });
});
