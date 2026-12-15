import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import {
  ALL_HISTORY_EVENT_KINDS,
  type HistorySearchFilterState,
} from "@store/uiStore";
import { EVENT_KIND_OPTIONS } from "@utils/historyEventKindOptions";
import {
  ALL_WORKFLOW_HARNESSES,
  ALL_WORKFLOW_STATES,
  WORKFLOW_HARNESS_OPTIONS,
  WORKFLOW_STATE_OPTIONS,
} from "@utils/dateRangeFilter";
import {
  ClearFiltersPill,
  DateRangeFilterPill,
  FilterPillRow,
  MultiSelectFilterPill,
  PopoverFilterPill,
  ToggleFilterPill,
} from "@components/shared";
import { Icon } from "../shared/Icon";

export interface HistorySearchFilterPillsProps {
  filters: HistorySearchFilterState;
  /** A filter change that re-runs the search right away. */
  onFilterChange: (next: HistorySearchFilterState) => void;
  /** A path edit, which re-runs the search after a typing pause. */
  onPathContainsChange: (pathContains: string) => void;
  /** The shown run's workflow name when "Only this workflow" applies, else null. */
  scopeWorkflowName: string | null;
  activeFilterCount: number;
  onReset: () => void;
}

/** Every history search filter as one row of filter pills (`FilterPills`). */
export function HistorySearchFilterPills({
  filters,
  onFilterChange,
  onPathContainsChange,
  scopeWorkflowName,
  activeFilterCount,
  onReset,
}: HistorySearchFilterPillsProps) {
  const path = filters.pathContains.trim();

  return (
    <FilterPillRow
      id="history-search-filters"
      ariaLabel="History search filters"
    >
      <MultiSelectFilterPill
        id="history-event-kind-filter"
        selectedValues={filters.eventKinds}
        allValues={ALL_HISTORY_EVENT_KINDS}
        onChange={(eventKinds) => onFilterChange({ ...filters, eventKinds })}
        options={EVENT_KIND_OPTIONS}
        pluralLabel="Events"
        dropdownMinWidth={180}
      />

      <MultiSelectFilterPill
        id="history-harness-filter"
        selectedValues={filters.harnesses}
        allValues={ALL_WORKFLOW_HARNESSES}
        onChange={(harnesses) => onFilterChange({ ...filters, harnesses })}
        options={WORKFLOW_HARNESS_OPTIONS}
        pluralLabel="Harnesses"
      />

      <MultiSelectFilterPill
        id="history-outcome-filter"
        selectedValues={filters.executionStates}
        allValues={ALL_WORKFLOW_STATES}
        onChange={(executionStates) =>
          onFilterChange({ ...filters, executionStates })
        }
        options={WORKFLOW_STATE_OPTIONS}
        pluralLabel="Outcomes"
        dropdownMinWidth={150}
      />

      <DateRangeFilterPill
        id="history-date-filter"
        value={filters.dateRange}
        onChange={(dateRange) => onFilterChange({ ...filters, dateRange })}
      />

      <PopoverFilterPill
        id="history-path-filter"
        label={path ? `Path: ${path}` : "Path"}
        ariaLabel="File path contains"
        active={path.length > 0}
        popupWidth={260}
      >
        {(close) => (
          <div className="relative p-2">
            <Icon
              name="search"
              className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-xxs text-description-fg"
            />
            <input
              type="text"
              value={filters.pathContains}
              onChange={(event) => onPathContainsChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === KEYBOARD_KEYS.ENTER) {
                  event.preventDefault();
                  close();
                }
              }}
              placeholder="File path contains..."
              aria-label="File path contains"
              className="h-(--cy-input-height) w-full rounded-sm border border-input-border bg-input-bg pl-7 pr-2 text-xs text-input-fg outline-hidden focus:border-focus-border"
            />
          </div>
        )}
      </PopoverFilterPill>

      {scopeWorkflowName && (
        <ToggleFilterPill
          pressed={filters.workflowOnly}
          onToggle={() =>
            onFilterChange({ ...filters, workflowOnly: !filters.workflowOnly })
          }
          ariaLabel={`This workflow only: ${scopeWorkflowName}`}
          title={`Only results from ${scopeWorkflowName}`}
        >
          <span className="truncate">Only {scopeWorkflowName}</span>
        </ToggleFilterPill>
      )}

      {activeFilterCount > 0 && (
        <ClearFiltersPill
          onClick={onReset}
          ariaLabel="Clear history search filters"
        />
      )}
    </FilterPillRow>
  );
}
