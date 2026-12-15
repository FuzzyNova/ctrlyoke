import React from "react";
import {
  ClearFiltersPill,
  DateRangeFilterPill,
  FilterPillRow,
  MultiSelectFilterPill,
  ToggleFilterPill,
} from "../shared";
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

interface WorkflowFilterControlsProps {
  filters: WorkflowListFilters;
  /** Keeps element ids unique when two lists are mounted at once. */
  idPrefix: string;
}

/**
 * State, schedule, harness, date and favorites filters for a workflow list
 * (`useWorkflowListFilters`) as one row of filter pills (`FilterPills`), with
 * a Clear pill while any of them is on.
 */
export const WorkflowFilterControls: React.FC<WorkflowFilterControlsProps> = ({
  filters,
  idPrefix,
}) => (
  <FilterPillRow ariaLabel="Workflow filters">
    <MultiSelectFilterPill
      id={`${idPrefix}-state-filter`}
      selectedValues={filters.selectedStates}
      allValues={ALL_WORKFLOW_STATES}
      onChange={filters.setSelectedStates}
      options={WORKFLOW_STATE_OPTIONS}
      pluralLabel="States"
      dropdownMinWidth={150}
    />

    <MultiSelectFilterPill
      id={`${idPrefix}-schedule-filter`}
      selectedValues={filters.selectedScheduleStates}
      allValues={ALL_WORKFLOW_SCHEDULE_FILTERS}
      onChange={filters.setSelectedScheduleStates}
      options={WORKFLOW_SCHEDULE_FILTER_OPTIONS}
      pluralLabel="Schedules"
      dropdownMinWidth={150}
    />

    <MultiSelectFilterPill
      id={`${idPrefix}-harness-filter`}
      selectedValues={filters.selectedHarnesses}
      allValues={ALL_WORKFLOW_HARNESSES}
      onChange={filters.setSelectedHarnesses}
      options={WORKFLOW_HARNESS_OPTIONS}
      pluralLabel="Harnesses"
    />

    <DateRangeFilterPill
      id={`${idPrefix}-date-filter`}
      value={filters.dateFilter}
      onChange={filters.setDateFilter}
    />

    <ToggleFilterPill
      pressed={filters.favoritesOnly}
      onToggle={filters.toggleFavoritesOnly}
      ariaLabel="Favorites only"
      title="Favorites only"
    >
      <Icon
        name={
          filters.favoritesOnly ? "codicon-star-full" : "codicon-star-empty"
        }
        className={`text-xs ${filters.favoritesOnly ? "text-favorite" : ""}`}
      />
      <span>Favorites</span>
    </ToggleFilterPill>

    {filters.filtersActive && (
      <ClearFiltersPill
        onClick={filters.resetFilters}
        ariaLabel="Clear workflow filters"
      />
    )}
  </FilterPillRow>
);
