import {
  EXECUTION_STATES,
  HARNESS_IDS,
  HARNESS_INFO,
} from "@root/types/DashboardConstants";

export type DateRangePreset =
  | typeof DATE_RANGE_PRESETS.ALL
  | "last7"
  | "last30"
  | "lastMonth"
  | typeof DATE_RANGE_PRESETS.CUSTOM;

export const DATE_RANGE_PRESETS = {
  ALL: "all",
  CUSTOM: "custom",
} as const;

export interface DateRangeFilter {
  preset: DateRangePreset;
  from: string;
  to: string;
}

export const DEFAULT_DATE_RANGE_FILTER: DateRangeFilter = {
  preset: DATE_RANGE_PRESETS.ALL,
  from: "",
  to: "",
};

const DATE_INPUT_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const ALL_WORKFLOW_STATES = Object.values(EXECUTION_STATES);
export const ALL_WORKFLOW_HARNESSES = Object.values(HARNESS_IDS);

export const WORKFLOW_STATE_OPTIONS = ALL_WORKFLOW_STATES.map((state) => ({
  value: state,
  label: state,
}));

export const WORKFLOW_HARNESS_OPTIONS = ALL_WORKFLOW_HARNESSES.map(
  (harness) => ({
    value: harness,
    label: HARNESS_INFO[harness].name,
  })
);

function formatDateInput(timestamp: number): string {
  return DATE_INPUT_FORMATTER.format(new Date(timestamp));
}

export function getDatePresetRange(
  preset: Exclude<
    DateRangePreset,
    typeof DATE_RANGE_PRESETS.ALL | typeof DATE_RANGE_PRESETS.CUSTOM
  >
): Pick<DateRangeFilter, "from" | "to"> {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (preset === "lastMonth") {
    const from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const to = new Date(today.getFullYear(), today.getMonth(), 0);
    return {
      from: formatDateInput(from.getTime()),
      to: formatDateInput(to.getTime()),
    };
  }

  const days = preset === "last7" ? 6 : 29;
  const from = new Date(today);
  from.setDate(today.getDate() - days);

  return {
    from: formatDateInput(from.getTime()),
    to: formatDateInput(today.getTime()),
  };
}

export function getDateStartMs(date: string): number | null {
  if (!date) return null;
  const parsed = new Date(`${date}T00:00:00`);
  const time = parsed.getTime();
  return Number.isNaN(time) ? null : time;
}

export function getDateEndMs(date: string): number | null {
  if (!date) return null;
  const parsed = new Date(`${date}T23:59:59.999`);
  const time = parsed.getTime();
  return Number.isNaN(time) ? null : time;
}

/** The date filter's presets, in menu order. */
export const DATE_PRESET_OPTIONS: ReadonlyArray<{
  value: DateRangePreset;
  label: string;
}> = [
  { value: DATE_RANGE_PRESETS.ALL, label: "Any time" },
  { value: "last7", label: "Last 7 days" },
  { value: "last30", label: "Last 30 days" },
  { value: "lastMonth", label: "Last month" },
  { value: DATE_RANGE_PRESETS.CUSTOM, label: "Custom range" },
];

/**
 * The filter after choosing `preset`. A named preset fills in its dates;
 * Custom keeps whatever dates are already set so they can be adjusted.
 */
export function applyDateRangePreset(
  value: DateRangeFilter,
  preset: DateRangePreset
): DateRangeFilter {
  if (preset === DATE_RANGE_PRESETS.ALL) {
    return { ...DEFAULT_DATE_RANGE_FILTER };
  }
  if (preset === DATE_RANGE_PRESETS.CUSTOM) {
    return { ...value, preset };
  }
  return { preset, ...getDatePresetRange(preset) };
}

/**
 * The filter after editing one end of a custom range. Clearing the last
 * remaining date falls back to Any time.
 */
export function applyDateRangeBound(
  value: DateRangeFilter,
  bound: "from" | "to",
  nextValue: string
): DateRangeFilter {
  const otherBound = bound === "from" ? value.to : value.from;
  return {
    ...value,
    preset:
      nextValue || otherBound
        ? DATE_RANGE_PRESETS.CUSTOM
        : DATE_RANGE_PRESETS.ALL,
    [bound]: nextValue,
  };
}

const DATE_LABEL_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

/** A short label for the filter: the preset's name, or a custom range's dates. */
export function formatDateRangeLabel(value: DateRangeFilter): string {
  if (value.preset !== DATE_RANGE_PRESETS.CUSTOM) {
    return (
      DATE_PRESET_OPTIONS.find((option) => option.value === value.preset)
        ?.label ?? "Any time"
    );
  }
  const format = (date: string) =>
    date ? DATE_LABEL_FORMATTER.format(new Date(`${date}T00:00:00`)) : "";
  if (value.from && value.to)
    return `${format(value.from)} – ${format(value.to)}`;
  if (value.from) return `From ${format(value.from)}`;
  if (value.to) return `Until ${format(value.to)}`;
  return "Custom range";
}

/**
 * A date filter narrows results once either end is set. A preset always sets
 * both; Custom with no dates yet narrows nothing.
 */
export function isDateRangeFilterActive(value: DateRangeFilter): boolean {
  return value.from.length > 0 || value.to.length > 0;
}
