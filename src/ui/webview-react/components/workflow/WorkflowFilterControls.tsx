import React from "react";
import { DateRangeFilterControls, MultiCheckboxDropdown } from "../shared";
import { Icon } from "../shared/Icon";
import type { WorkflowListFilters } from "@hooks/useWorkflowListFilters";
import {
  ALL_WORKFLOW_SCHEDULE_FILTERS,
  WORKFLOW_SCHEDULE_FILTER_OPTIONS,
} from "../../constants";
import {
  ALL_WORKFLOW_HARNESSES,
  ALL_WORKFLOW_STATES,
  WORKFLOW_HARNESS_OPTIONS,
  WORKFLOW_STATE_OPTIONS,
} from "../../utils/dateRangeFilter";
import { formatMultiFilterLabel } from "../../utils/filterLabels";

interface WorkflowFilterControlsProps {
  filters: WorkflowListFilters;
  /** Keeps element ids unique when two lists are mounted at once. */
  idPrefix: string;
}

/**
 * State, schedule, harness, date and favorites filters for a workflow list
 * (`useWorkflowListFilters`), with a button that clears them.
 */
export const WorkflowFilterControls: React.FC<WorkflowFilterControlsProps> = ({
  filters,
  idPrefix,
}) => (
  <div className="flex min-w-0 items-start gap-2">
    <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
      <div className="shrink-0 text-xs text-description-fg">
        <MultiCheckboxDropdown
          id={`${idPrefix}-state-filter`}
          selectedValues={filters.selectedStates}
          onChange={filters.setSelectedStates}
          options={WORKFLOW_STATE_OPTIONS}
          placeholder="No States"
          buttonLabel={formatMultiFilterLabel(
            filters.selectedStates,
            ALL_WORKFLOW_STATES,
            "States",
            WORKFLOW_STATE_OPTIONS
          )}
          className="w-fit min-w-[96px]"
          dropdownMaxHeight="260px"
        />
      </div>

      <div className="shrink-0 text-xs text-description-fg">
        <MultiCheckboxDropdown
          id={`${idPrefix}-schedule-filter`}
          selectedValues={filters.selectedScheduleStates}
          onChange={filters.setSelectedScheduleStates}
          options={WORKFLOW_SCHEDULE_FILTER_OPTIONS}
          placeholder="No Schedules"
          buttonLabel={formatMultiFilterLabel(
            filters.selectedScheduleStates,
            ALL_WORKFLOW_SCHEDULE_FILTERS,
            "Schedules",
            WORKFLOW_SCHEDULE_FILTER_OPTIONS
          )}
          className="w-fit min-w-[112px]"
          dropdownMaxHeight="260px"
        />
      </div>

      <div className="shrink-0 text-xs text-description-fg">
        <MultiCheckboxDropdown
          id={`${idPrefix}-harness-filter`}
          selectedValues={filters.selectedHarnesses}
          onChange={filters.setSelectedHarnesses}
          options={WORKFLOW_HARNESS_OPTIONS}
          placeholder="No Harnesses"
          buttonLabel={formatMultiFilterLabel(
            filters.selectedHarnesses,
            ALL_WORKFLOW_HARNESSES,
            "Harnesses",
            WORKFLOW_HARNESS_OPTIONS
          )}
          className="w-fit min-w-[116px]"
          dropdownMaxHeight="260px"
          dropdownMinWidth={170}
        />
      </div>

      <DateRangeFilterControls
        value={filters.dateFilter}
        onChange={filters.setDateFilter}
      />

      <button
        type="button"
        onClick={filters.toggleFavoritesOnly}
        title="Favorites only"
        aria-label="Favorites only"
        aria-pressed={filters.favoritesOnly}
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border transition-colors ${
          filters.favoritesOnly
            ? "border-focus-border bg-btn-bg text-favorite"
            : "border-btn-border bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
        }`}
      >
        <Icon
          name={
            filters.favoritesOnly ? "codicon-star-full" : "codicon-star-empty"
          }
          className="text-xs"
        />
      </button>
    </div>

    <button
      type="button"
      onClick={filters.resetFilters}
      disabled={!filters.filtersActive}
      title="Clear workflow filters"
      aria-label="Clear workflow filters"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-btn-border bg-btn-secondary-bg text-btn-secondary-fg transition-colors hover:bg-btn-secondary-hover disabled:cursor-default disabled:opacity-50 disabled:hover:bg-btn-secondary-bg"
    >
      <Icon name="clear-all" className="text-xxs" />
    </button>
  </div>
);
