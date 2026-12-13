import React from "react";
import {
  DATE_RANGE_PRESETS,
  getDatePresetRange,
  type DateRangeFilter,
  type DateRangePreset,
} from "../../utils/dateRangeFilter";
import type { SelectOption } from "@root/types/SelectOption";
import { CustomSelect } from "./CustomSelect";

const DATE_PRESET_OPTIONS: SelectOption[] = [
  { value: DATE_RANGE_PRESETS.ALL, label: "Any time" },
  { value: "last7", label: "Last 7 days" },
  { value: "last30", label: "Last 30 days" },
  { value: "lastMonth", label: "Last month" },
  { value: DATE_RANGE_PRESETS.CUSTOM, label: "Custom range" },
];

export interface DateRangeFilterControlsProps {
  value: DateRangeFilter;
  onChange: (value: DateRangeFilter) => void;
}

export const DateRangeFilterControls: React.FC<
  DateRangeFilterControlsProps
> = ({ value, onChange }) => {
  const handleDatePresetChange = (preset: DateRangePreset) => {
    if (preset === DATE_RANGE_PRESETS.ALL) {
      onChange({ preset: DATE_RANGE_PRESETS.ALL, from: "", to: "" });
      return;
    }

    if (preset === DATE_RANGE_PRESETS.CUSTOM) {
      onChange({
        ...value,
        preset,
      });
      return;
    }

    onChange({
      preset,
      ...getDatePresetRange(preset),
    });
  };

  const handleDateBoundChange = (bound: "from" | "to", nextValue: string) => {
    onChange({
      ...value,
      preset:
        nextValue || value[bound === "from" ? "to" : "from"]
          ? DATE_RANGE_PRESETS.CUSTOM
          : DATE_RANGE_PRESETS.ALL,
      [bound]: nextValue,
    });
  };

  return (
    <>
      <div className="w-32 shrink-0">
        <CustomSelect
          triggerAriaLabel="Workflow date preset"
          value={value.preset}
          onChange={(next) => handleDatePresetChange(next as DateRangePreset)}
          options={DATE_PRESET_OPTIONS}
        />
      </div>

      {value.preset === DATE_RANGE_PRESETS.CUSTOM && (
        <>
          <input
            type="date"
            aria-label="Workflow date from"
            value={value.from}
            onChange={(event) =>
              handleDateBoundChange("from", event.target.value)
            }
            className="h-(--cy-input-height) w-[128px] shrink-0 rounded-sm border border-input-border bg-input-bg px-1.5 text-xs text-input-fg outline-hidden focus:border-focus-border"
          />
          <input
            type="date"
            aria-label="Workflow date to"
            value={value.to}
            onChange={(event) =>
              handleDateBoundChange("to", event.target.value)
            }
            className="h-(--cy-input-height) w-[128px] shrink-0 rounded-sm border border-input-border bg-input-bg px-1.5 text-xs text-input-fg outline-hidden focus:border-focus-border"
          />
        </>
      )}
    </>
  );
};
