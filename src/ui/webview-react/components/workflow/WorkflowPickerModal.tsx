import React, { useMemo, useRef } from "react";
import { useWorkflowRowHeightEstimate } from "@hooks/useWorkflowRowHeightEstimate";
import { Modal } from "../shared/Modal";
import { Button } from "../shared/Button";
import { Icon } from "../shared/Icon";
import { VirtualizedDropdownList } from "../shared/VirtualizedDropdownList";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import { useElementTier } from "@hooks/useElementNarrow";
import {
  sortRecentWorkflows,
  useWorkflowListFilters,
} from "@hooks/useWorkflowListFilters";
import { resolveWorkflowRowTier, type WorkflowRowTier } from "../../constants";
import { WORKFLOW_ROW_TIERS } from "@root/types/DashboardConstants";
import { WorkflowDropdownHeader } from "./WorkflowDropdownHeader";
import { WorkflowFilterControls } from "./WorkflowFilterControls";
import { RecentWorkflowRow } from "./WorkflowList";
import type { WorkflowKey } from "@root/types/CtrlYokeTypes";

export const WORKFLOW_PICKER_TEXT = {
  loading: "Loading workflows…",
  noMatch: "No workflows match your search.",
  empty: "There are no other workflows yet.",
} as const;

interface WorkflowPickerModalProps {
  title: string;
  /** The workflow being added to, which cannot be picked into itself. */
  excludeWorkflowKey?: WorkflowKey;
  onPick: (workflow: RecentWorkflow) => void;
  onClose: () => void;
  /** Rendered as a footer button that picks a file instead of a workflow. */
  browseFileLabel?: string;
  onBrowseFile?: () => void;
  /** Picking is refused while another copy request is in flight. */
  pickDisabled?: boolean;
}

/**
 * Pick one of the project's workflows, with the workflow switcher's rows,
 * search and filters. Unlike the switcher it only picks: rows carry no
 * favorite, delete, schedule or run-panel actions, and running workflows
 * sort with the rest instead of being pinned.
 */
export const WorkflowPickerModal: React.FC<WorkflowPickerModalProps> = ({
  title,
  excludeWorkflowKey,
  onPick,
  onClose,
  browseFileLabel,
  onBrowseFile,
  pickDisabled = false,
}) => {
  const recentWorkflows = useUiStore((s) => s.recentWorkflows);
  const loaded = useUiStore((s) => s.recentWorkflowsLoaded);
  const sorted = useMemo(
    () => sortRecentWorkflows(recentWorkflows),
    [recentWorkflows]
  );
  const filters = useWorkflowListFilters(sorted);
  const seen = new Set<string>();
  const estimatedRowHeight = useWorkflowRowHeightEstimate();
  const rows = sorted.filter((workflow) => {
    const key = workflow.address.workflowKey;
    if (key === excludeWorkflowKey || seen.has(key)) return false;
    seen.add(key);
    return filters.matches(workflow);
  });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [tierRef, tier] = useElementTier<WorkflowRowTier, HTMLDivElement>(
    resolveWorkflowRowTier,
    WORKFLOW_ROW_TIERS.STACKED
  );
  const setScrollContainer = (node: HTMLDivElement | null) => {
    scrollRef.current = node;
    tierRef(node);
  };

  return (
    <Modal
      isOpen
      title={title}
      onClose={onClose}
      size="lg"
      fullWidthOnNarrow
      bodyClassName="p-0"
      restoreFocusOnClose
      initialFocusRef={searchRef}
      footer={
        onBrowseFile && browseFileLabel ? (
          <Button variant="secondary" onClick={onBrowseFile}>
            <Icon name="folder-opened" className="mr-1.5" />
            {browseFileLabel}
          </Button>
        ) : undefined
      }
    >
      <WorkflowDropdownHeader
        searchValue={filters.search}
        onSearchChange={filters.setSearch}
        showSearch
        showFilters
        searchInputRef={searchRef}
        filtersOpen={filters.filtersOpen}
        filtersActive={filters.filtersActive}
        onToggleFilters={filters.toggleFiltersOpen}
        filterControls={
          <WorkflowFilterControls
            filters={filters}
            idPrefix="workflow-picker"
          />
        }
      />
      <div
        ref={setScrollContainer}
        role="list"
        aria-label="Workflows"
        className="workflow-menu-items max-h-[60vh] min-h-[120px] overflow-y-auto overflow-x-clip py-1"
      >
        {rows.length > 0 ? (
          <VirtualizedDropdownList
            items={rows}
            getItemKey={(workflow) => workflow.address.workflowKey}
            scrollContainerRef={scrollRef}
            estimatedRowHeight={estimatedRowHeight}
            renderItem={(workflow) => (
              <RecentWorkflowRow
                workflow={workflow}
                currentAddress={null}
                tier={tier}
                onSelect={() => {
                  if (!pickDisabled) onPick(workflow);
                }}
              />
            )}
          />
        ) : (
          <div
            role={loaded ? undefined : "status"}
            className="flex items-center gap-2 px-3 py-2 text-sm text-description-fg"
          >
            {!loaded && (
              <Icon name="loading" className="codicon-modifier-spin" />
            )}
            {!loaded
              ? WORKFLOW_PICKER_TEXT.loading
              : filters.isFiltering
                ? WORKFLOW_PICKER_TEXT.noMatch
                : WORKFLOW_PICKER_TEXT.empty}
          </div>
        )}
      </div>
    </Modal>
  );
};
