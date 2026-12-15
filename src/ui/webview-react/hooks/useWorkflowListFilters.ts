import { useCallback, useState } from "react";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import {
  ALL_WORKFLOW_SCHEDULE_FILTERS,
  WORKFLOW_SCHEDULE_FILTER_VALUES,
} from "../constants";
import {
  ALL_WORKFLOW_HARNESSES,
  ALL_WORKFLOW_STATES,
  DEFAULT_DATE_RANGE_FILTER,
  getDateEndMs,
  getDateStartMs,
  isDateRangeFilterActive,
  type DateRangeFilter,
} from "../utils/dateRangeFilter";
import { isMultiFilterActive } from "../utils/filterLabels";
import { upcomingScheduleRunAt } from "@utils/workflowScheduleDisplay";

/** Favorites first, then most recently modified. */
export function sortRecentWorkflows(
  workflows: RecentWorkflow[]
): RecentWorkflow[] {
  return [...workflows].sort((a, b) => {
    if ((a.isFavorite ?? false) !== (b.isFavorite ?? false)) {
      return (a.isFavorite ?? false) ? -1 : 1;
    }

    return (b.lastModifiedAt ?? 0) - (a.lastModifiedAt ?? 0);
  });
}

/**
 * What the filters read from a row: a recent lineage, or a running
 * workflow summary that names its lineage by `workflowKey`.
 */
export type WorkflowFilterSubject = Pick<
  RecentWorkflow,
  | "workflowName"
  | "executionState"
  | "harness"
  | "lastModifiedAt"
  | "startedAt"
  | "isFavorite"
  | "schedule"
> & {
  workflowKey?: string;
  address?: Pick<RecentWorkflow["address"], "workflowKey">;
  filePath?: string;
  workingFilePath?: string;
  completedAt?: number;
};

export interface WorkflowListFilters {
  search: string;
  setSearch: (value: string) => void;
  filtersOpen: boolean;
  toggleFiltersOpen: () => void;
  selectedStates: string[];
  setSelectedStates: (values: string[]) => void;
  selectedHarnesses: string[];
  setSelectedHarnesses: (values: string[]) => void;
  selectedScheduleStates: string[];
  setSelectedScheduleStates: (values: string[]) => void;
  dateFilter: DateRangeFilter;
  setDateFilter: (value: DateRangeFilter) => void;
  favoritesOnly: boolean;
  toggleFavoritesOnly: () => void;
  /** Any filter other than the search text narrows the list. */
  filtersActive: boolean;
  /** The search text or a filter narrows the list. */
  isFiltering: boolean;
  resetFilters: () => void;
  /** Whether a row passes the search text and every filter. */
  matches: (workflow: WorkflowFilterSubject) => boolean;
}

/**
 * Search text and filters for a list of workflow lineages, shared by the
 * workflow switcher and the workflow picker. `sortedRecentWorkflows` lets a
 * running row borrow its lineage's favorite flag and next scheduled run.
 */
export function useWorkflowListFilters(
  sortedRecentWorkflows: RecentWorkflow[]
): WorkflowListFilters {
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedStates, setSelectedStates] = useState<string[]>(() => [
    ...ALL_WORKFLOW_STATES,
  ]);
  const [selectedHarnesses, setSelectedHarnesses] = useState<string[]>(() => [
    ...ALL_WORKFLOW_HARNESSES,
  ]);
  const [selectedScheduleStates, setSelectedScheduleStates] = useState<
    string[]
  >(() => [...ALL_WORKFLOW_SCHEDULE_FILTERS]);
  const [dateFilter, setDateFilter] = useState<DateRangeFilter>(
    DEFAULT_DATE_RANGE_FILTER
  );
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const hostTimeZone = useUiStore((s) => s.hostTimeZone);

  const toggleFiltersOpen = useCallback(
    () => setFiltersOpen((open) => !open),
    []
  );
  const toggleFavoritesOnly = useCallback(
    () => setFavoritesOnly((only) => !only),
    []
  );
  const resetFilters = useCallback(() => {
    setSelectedStates([...ALL_WORKFLOW_STATES]);
    setSelectedScheduleStates([...ALL_WORKFLOW_SCHEDULE_FILTERS]);
    setSelectedHarnesses([...ALL_WORKFLOW_HARNESSES]);
    setDateFilter(DEFAULT_DATE_RANGE_FILTER);
    setFavoritesOnly(false);
  }, []);

  const filtersActive =
    isMultiFilterActive(selectedStates, ALL_WORKFLOW_STATES) ||
    isMultiFilterActive(
      selectedScheduleStates,
      ALL_WORKFLOW_SCHEDULE_FILTERS
    ) ||
    isMultiFilterActive(selectedHarnesses, ALL_WORKFLOW_HARNESSES) ||
    isDateRangeFilterActive(dateFilter) ||
    favoritesOnly;
  const normalizedSearch = search.trim().toLowerCase();
  const isFiltering = normalizedSearch.length > 0 || filtersActive;
  const dateStartMs = getDateStartMs(dateFilter.from);
  const dateEndMs = getDateEndMs(dateFilter.to);
  const scheduleNow = Date.now();

  const matches = (workflow: WorkflowFilterSubject): boolean => {
    const isFavorite =
      workflow.isFavorite ??
      sortedRecentWorkflows.some(
        (recentWorkflow) =>
          recentWorkflow.address.workflowKey === workflow.workflowKey &&
          (recentWorkflow.isFavorite ?? false)
      );
    const workflowKey = workflow.workflowKey ?? workflow.address?.workflowKey;
    const matchingRecentLineage = sortedRecentWorkflows.find(
      (recentWorkflow) => recentWorkflow.address.workflowKey === workflowKey
    );
    // The recent lineage carries the host's next-run time; a row with no
    // recent entry falls back to its own schedule.
    const isScheduled =
      upcomingScheduleRunAt(
        matchingRecentLineage ?? workflow,
        scheduleNow,
        hostTimeZone
      ) !== null;

    if (
      (favoritesOnly && !isFavorite) ||
      (!selectedScheduleStates.includes(
        WORKFLOW_SCHEDULE_FILTER_VALUES.SCHEDULED
      ) &&
        isScheduled) ||
      (!selectedScheduleStates.includes(
        WORKFLOW_SCHEDULE_FILTER_VALUES.UNSCHEDULED
      ) &&
        !isScheduled) ||
      !selectedStates.includes(workflow.executionState) ||
      (workflow.harness
        ? !selectedHarnesses.includes(workflow.harness)
        : selectedHarnesses.length !== ALL_WORKFLOW_HARNESSES.length)
    ) {
      return false;
    }

    const workflowTimestamp =
      workflow.lastModifiedAt ?? workflow.startedAt ?? workflow.completedAt;
    if (
      (dateStartMs !== null || dateEndMs !== null) &&
      workflowTimestamp === undefined
    ) {
      return false;
    }
    if (
      workflowTimestamp !== undefined &&
      dateStartMs !== null &&
      workflowTimestamp < dateStartMs
    ) {
      return false;
    }
    if (
      workflowTimestamp !== undefined &&
      dateEndMs !== null &&
      workflowTimestamp > dateEndMs
    ) {
      return false;
    }

    if (!normalizedSearch) return true;

    return [
      workflow.workflowName,
      workflow.workflowKey,
      workflow.workingFilePath,
      workflow.executionState,
    ].some((value) => value?.toLowerCase().includes(normalizedSearch));
  };

  return {
    search,
    setSearch,
    filtersOpen,
    toggleFiltersOpen,
    selectedStates,
    setSelectedStates,
    selectedHarnesses,
    setSelectedHarnesses,
    selectedScheduleStates,
    setSelectedScheduleStates,
    dateFilter,
    setDateFilter,
    favoritesOnly,
    toggleFavoritesOnly,
    filtersActive,
    isFiltering,
    resetFilters,
    matches,
  };
}
