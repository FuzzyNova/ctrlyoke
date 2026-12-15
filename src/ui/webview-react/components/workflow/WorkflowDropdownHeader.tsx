import React from "react";
import { CollapsibleRegion, ExitButton } from "@components/shared";
import { Icon } from "../shared/Icon";

interface WorkflowDropdownHeaderProps {
  /** Omitted together with `title` when the surrounding dialog already names the list. */
  icon?: string;
  title?: string;
  onClose?: () => void;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  showSearch?: boolean;
  showFilters?: boolean;
  filtersOpen?: boolean;
  filtersActive?: boolean;
  onToggleFilters?: () => void;
  filterControls?: React.ReactNode;
  /** Lets a picker focus the search field when it opens. */
  searchInputRef?: React.Ref<HTMLInputElement>;
  /**
   * The list is at its compact width: the icon and title give their room to
   * the search field (the title stays for screen readers).
   */
  compact?: boolean;
}

export const WorkflowDropdownHeader: React.FC<WorkflowDropdownHeaderProps> = ({
  icon,
  title,
  onClose,
  searchValue = "",
  onSearchChange,
  showSearch = false,
  showFilters = false,
  filtersOpen = false,
  filtersActive = false,
  onToggleFilters,
  filterControls,
  searchInputRef,
  compact = false,
}) => {
  const showTitle = !compact && Boolean(icon || title);
  return (
    <div className="workflow-menu-header px-3 py-2 text-xs font-semibold text-description-fg uppercase tracking-wider border-b border-dropdown-border bg-editor-bg shrink-0">
      <div
        className={`grid items-center gap-2 ${
          showTitle
            ? "grid-cols-[auto_minmax(0,1fr)_auto]"
            : "grid-cols-[minmax(0,1fr)_auto]"
        }`}
      >
        {showTitle ? (
          <div className="flex items-center gap-1.5">
            {icon && <Icon name={icon} className="text-sm" />}
            {title && <span className="whitespace-nowrap">{title}</span>}
          </div>
        ) : (
          title && <span className="sr-only">{title}</span>
        )}

        {showSearch && onSearchChange ? (
          <div className="flex w-full max-w-[360px] justify-self-center items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <Icon
                name="search"
                className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-description-fg pointer-events-none"
              />
              <input
                ref={searchInputRef}
                type="search"
                name="workflow-search"
                autoComplete="off"
                aria-label="Search workflows"
                placeholder="Search workflows"
                value={searchValue}
                onChange={(event) => onSearchChange(event.target.value)}
                className="w-full h-(--cy-exit-button-size) pl-7 pr-2 text-xs font-normal normal-case tracking-normal bg-input-bg text-input-fg border border-input-border rounded-sm outline-hidden focus:border-focus-border"
              />
            </div>
            {showFilters && onToggleFilters && (
              <button
                type="button"
                onClick={onToggleFilters}
                title={
                  filtersOpen ? "Close workflow filters" : "Filter workflows"
                }
                aria-label={
                  filtersOpen ? "Close workflow filters" : "Filter workflows"
                }
                aria-expanded={filtersOpen}
                className={`control-button flex h-(--cy-exit-button-size) w-(--cy-exit-button-size) appearance-none items-center justify-center rounded-sm border p-0 leading-none transition-colors ${
                  filtersOpen || filtersActive
                    ? "border-focus-border bg-btn-bg text-btn-fg"
                    : "border-btn-border bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
                }`}
              >
                <Icon name="filter" className="block leading-none" />
              </button>
            )}
          </div>
        ) : (
          <div />
        )}

        <div className="flex justify-end">
          {onClose && (
            <ExitButton
              onClick={onClose}
              title="Close workflow menu"
              aria-label="Close workflow menu"
            />
          )}
        </div>
      </div>

      {showFilters && filterControls && (
        <CollapsibleRegion collapsed={!filtersOpen}>
          <div className="overflow-hidden normal-case tracking-normal">
            <div className="mt-2 pt-2 border-t border-dropdown-border">
              {filterControls}
            </div>
          </div>
        </CollapsibleRegion>
      )}
    </div>
  );
};
