import {
  OUTPUT_TABS,
  PANEL_SHORTCUT_TARGETS,
  type OutputTab,
} from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { FONT_SIZE_LIMITS } from "@root/types/CtrlYokeSettings";
import React, { useEffect, useRef, useState } from "react";
import { ExpandCollapseAllDiffsButton, LiveDot } from "@components/shared";
import { expandCollapseAllDiffsAction } from "@components/shared/ExpandCollapseAllDiffsButton";
import {
  PROMPT_CHANGES_ICON,
  PromptChangesButton,
} from "@components/shared/PromptChangesButton";
import { TerminalSessionIcon } from "@components/output/TerminalSessionIcon";
import type { PromptChangeSummary } from "@utils/promptUndo";
import type { TerminalSession } from "@store/terminalStore";
import { Icon } from "../../shared/Icon";
import {
  ContextMenu,
  contextMenuAnchorFor,
  type ContextMenuAnchor,
  type ContextMenuEntry,
} from "../../shared/ContextMenu";
import { FocusModeButton } from "./FocusModeButton";
import { READ_LAST_RESPONSE_SHORTCUT } from "@hooks/useReadLastResponseKeyHandler";
import { useTouchTap } from "@hooks/useTouchTap";

export interface OutputSectionHeaderProps {
  activeOutputTab: OutputTab;
  activeTerminalSession: TerminalSession | null;
  anyDiffCollapsed: boolean;
  hasOutput: boolean;
  /** Steps hidden from the pane (the minimap's hidden steps). */
  hiddenOutputCount: number;
  /** Active filter dimensions: steps, subagents, child output and kinds. */
  activeFilterCount: number;
  /** True when steps are the only dimension filtered. */
  onlyStepsFiltered: boolean;
  isFilterDrawerOpen: boolean;
  isFindOpen: boolean;
  isExecutionActive: boolean;
  isFocusMode: boolean;
  isHeaderNarrow: boolean;
  isHeaderVeryNarrow: boolean;
  /** Below the minimal width: every output action but Focus mode is in the … menu. */
  isHeaderMinimal?: boolean;
  isTerminalCompact: boolean;
  refCallback: (node: HTMLElement | null) => void;
  showTerminalTab: boolean;
  terminalCanCloseActiveSession: boolean;
  /** Executing run identity shown only while a different run/draft is viewed. */
  terminalExecutionRunLabel: string | null;
  terminalFontSize: number;
  terminalSessionActive: boolean;
  useCompactLabels: boolean;
  workflowChangeSummary: PromptChangeSummary;
  onCollapseAllDiffs: () => void;
  onExpandAllDiffs: () => void;
  onExport: () => void;
  onReadLastResponse: () => void;
  onToggleFind: () => void;
  onClearOutputFilters: () => void;
  onToggleFilterDrawer: () => void;
  onNewTerminal: () => void;
  onSelectOutputTab: () => void;
  onSelectTerminalTab: () => void;
  onToggleFocusMode: () => void;
  onTerminalFontSizeChange: (size: number) => void;
  onTerminalSessionClose: () => void;
  onToggleCollapse: () => void;
  onWorkflowView: () => void;
  outputFontSize: number;
  onOutputFontSizeChange: (size: number) => void;
}

export const OutputSectionHeader: React.FC<OutputSectionHeaderProps> = ({
  activeOutputTab,
  activeTerminalSession,
  anyDiffCollapsed,
  hasOutput,
  hiddenOutputCount,
  activeFilterCount,
  onlyStepsFiltered,
  isFilterDrawerOpen,
  isFindOpen,
  isExecutionActive,
  isFocusMode,
  isHeaderNarrow,
  isHeaderVeryNarrow,
  isHeaderMinimal = false,
  isTerminalCompact,
  refCallback,
  showTerminalTab,
  terminalCanCloseActiveSession,
  terminalExecutionRunLabel,
  terminalFontSize,
  terminalSessionActive,
  useCompactLabels,
  workflowChangeSummary,
  onCollapseAllDiffs,
  onExpandAllDiffs,
  onExport,
  onReadLastResponse,
  onToggleFind,
  onClearOutputFilters,
  onToggleFilterDrawer,
  onNewTerminal,
  onSelectOutputTab,
  onSelectTerminalTab,
  onToggleFocusMode,
  onTerminalFontSizeChange,
  onTerminalSessionClose,
  onToggleCollapse,
  onWorkflowView,
  outputFontSize,
  onOutputFontSizeChange,
}) => {
  const collapseTap = useTouchTap(onToggleCollapse);
  const [overflowAnchor, setOverflowAnchor] =
    useState<ContextMenuAnchor | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const wasOpenOnPointerDown = useRef(false);
  // Very narrow (the tier where the font-size buttons go): the menu holds
  // output-only actions, so it shows on the Output tab only. Minimal: it also
  // carries View changes and Expand/collapse diffs, which are hidden from the
  // row, so it shows on every tab.
  const showOverflowMenu = isHeaderVeryNarrow || isHeaderMinimal;
  const showOverflowTrigger =
    isHeaderMinimal ||
    (isHeaderVeryNarrow && activeOutputTab === OUTPUT_TABS.OUTPUT);
  useEffect(() => {
    if (!showOverflowTrigger) setOverflowAnchor(null);
  }, [showOverflowTrigger]);

  // Very narrow: Find and Export fold into one … menu. Minimal: View changes and
  // Expand/collapse diffs join them, above a divider, in their row order.
  // Focus mode always stays visible. Following VS Code's panel title bars, the
  // menu is last except for Focus mode (our maximize), which stays rightmost.
  // Future header actions join this list rather than the row.
  const showChangesButton = workflowChangeSummary.total > 0;
  const minimalActions: ContextMenuEntry[] = [];
  if (isHeaderMinimal) {
    if (showChangesButton) {
      minimalActions.push({
        label: workflowChangeSummary.label,
        icon: PROMPT_CHANGES_ICON,
        title: workflowChangeSummary.title,
        disabled: false,
        onClick: onWorkflowView,
      });
    }
    if (hasOutput) {
      minimalActions.push({
        ...expandCollapseAllDiffsAction(anyDiffCollapsed),
        disabled: false,
        onClick: anyDiffCollapsed ? onExpandAllDiffs : onCollapseAllDiffs,
      });
    }
    if (minimalActions.length > 0) minimalActions.push({ type: "divider" });
  }
  const overflowActions: ContextMenuEntry[] = [
    ...minimalActions,
    {
      label:
        activeFilterCount > 0
          ? `Filter output (${activeFilterCount} active)`
          : "Filter output",
      icon: activeFilterCount > 0 ? "filter-filled" : "filter",
      disabled: false,
      onClick: onToggleFilterDrawer,
    },
    {
      label: "Find in output",
      icon: "search",
      disabled: false,
      onClick: onToggleFind,
    },
    {
      label: "Export output to markdown",
      icon: "share",
      disabled: !hasOutput,
      onClick: onExport,
    },
  ];

  const openOverflowMenu = () => {
    if (!overflowTriggerRef.current) return;
    setOverflowAnchor(contextMenuAnchorFor(overflowTriggerRef.current));
  };
  return (
    <div
      ref={refCallback}
      className="cy-section-header relative z-header cy-no-select justify-between"
    >
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="icon-btn cy-section-header-btn appearance-none"
          {...collapseTap}
          aria-label="Collapse output"
          title={withPanelShortcutHint(
            "Collapse output",
            PANEL_SHORTCUT_TARGETS.OUTPUT
          )}
        >
          <Icon
            name="chevron-right"
            className="text-xs rotate-90 transition-transform duration-150"
          />
        </button>

        {showTerminalTab ? (
          <div
            className="flex items-center ml-1"
            role="tablist"
            aria-label="Output views"
          >
            <button
              type="button"
              className={`cy-tab cy-tab-hc h-(--cy-section-header-button) ${activeOutputTab === OUTPUT_TABS.OUTPUT ? "cy-tab-active cy-tab-hc-selected" : "cy-tab-inactive"}`}
              onClick={onSelectOutputTab}
              aria-label="Output"
              aria-selected={activeOutputTab === OUTPUT_TABS.OUTPUT}
              role="tab"
            >
              <Icon
                name="output"
                className={`${isHeaderNarrow ? "codicon-lg px-1" : "codicon-sm"}`}
              />
              {!isHeaderNarrow && <span>Output</span>}
            </button>
            <button
              type="button"
              className={`cy-tab cy-tab-hc h-(--cy-section-header-button) ${activeOutputTab === OUTPUT_TABS.TERMINAL ? "cy-tab-active cy-tab-hc-selected" : "cy-tab-inactive"}`}
              onClick={onSelectTerminalTab}
              aria-label={
                terminalExecutionRunLabel
                  ? `Terminal · ${terminalExecutionRunLabel}`
                  : "Terminal"
              }
              title={
                terminalExecutionRunLabel
                  ? `Terminal · ${terminalExecutionRunLabel}`
                  : undefined
              }
              aria-selected={activeOutputTab === OUTPUT_TABS.TERMINAL}
              role="tab"
            >
              <Icon
                name="terminal"
                className={`${isHeaderNarrow ? "codicon-lg px-1" : "codicon-sm"}`}
              />
              {!isHeaderNarrow && <span>Terminal</span>}
              {!isHeaderNarrow && terminalExecutionRunLabel && (
                <span className="text-description-fg">
                  · {terminalExecutionRunLabel}
                </span>
              )}
              {terminalSessionActive && <LiveDot />}
            </button>
          </div>
        ) : (
          <span className="text-xs font-semibold uppercase tracking-wide text-description-fg ml-1 flex items-center gap-1">
            <Icon name="output" className="text-sm" />
            Output
          </span>
        )}

        {!isHeaderVeryNarrow && activeOutputTab === OUTPUT_TABS.OUTPUT ? (
          <div className="flex items-center gap-0.5 ml-1">
            <button
              className="icon-btn cy-section-header-btn"
              title="Decrease font size"
              aria-label="Decrease font size"
              onClick={() => onOutputFontSizeChange(outputFontSize - 1)}
              disabled={outputFontSize <= FONT_SIZE_LIMITS.output.min}
            >
              <Icon name="remove" className="codicon-sm" />
            </button>
            {!isHeaderNarrow && (
              <span className="text-xxs text-description-fg tabular-nums w-[20px] text-center select-none">
                {outputFontSize}
              </span>
            )}
            <button
              className="icon-btn cy-section-header-btn"
              title="Increase font size"
              aria-label="Increase font size"
              onClick={() => onOutputFontSizeChange(outputFontSize + 1)}
              disabled={outputFontSize >= FONT_SIZE_LIMITS.output.max}
            >
              <Icon name="add" className="codicon-sm" />
            </button>
          </div>
        ) : !isHeaderVeryNarrow && activeOutputTab === OUTPUT_TABS.TERMINAL ? (
          <div className="flex items-center gap-0.5 ml-1">
            <button
              className="icon-btn cy-section-header-btn"
              title="Decrease terminal font size"
              aria-label="Decrease terminal font size"
              onClick={() => onTerminalFontSizeChange(terminalFontSize - 1)}
              disabled={terminalFontSize <= FONT_SIZE_LIMITS.terminal.min}
            >
              <Icon name="remove" className="codicon-sm" />
            </button>
            {!isHeaderNarrow && (
              <span className="text-xxs text-description-fg tabular-nums w-[20px] text-center select-none">
                {terminalFontSize}
              </span>
            )}
            <button
              className="icon-btn cy-section-header-btn"
              title="Increase terminal font size"
              aria-label="Increase terminal font size"
              onClick={() => onTerminalFontSizeChange(terminalFontSize + 1)}
              disabled={terminalFontSize >= FONT_SIZE_LIMITS.terminal.max}
            >
              <Icon name="add" className="codicon-sm" />
            </button>
          </div>
        ) : null}
      </div>

      <div className="ml-auto flex min-w-0 items-center gap-1">
        {activeOutputTab === OUTPUT_TABS.TERMINAL && (
          <>
            {isTerminalCompact && activeTerminalSession && (
              <div className="flex items-center gap-1.5 min-w-0 mr-1">
                <TerminalSessionIcon session={activeTerminalSession} />
                <span className="text-xs text-foreground truncate max-w-[120px]">
                  {activeTerminalSession.stepName}
                </span>
              </div>
            )}

            <button
              className="icon-btn cy-section-header-btn px-1.5 text-xs"
              title="New Terminal"
              aria-label="New terminal"
              onClick={onNewTerminal}
            >
              <Icon name="add" className="text-xs" />
              {!isTerminalCompact && <span>New Terminal</span>}
            </button>

            {isTerminalCompact &&
              activeTerminalSession &&
              terminalCanCloseActiveSession && (
                <button
                  className="icon-btn cy-section-header-btn"
                  title="Close terminal"
                  aria-label="Close terminal"
                  onClick={onTerminalSessionClose}
                  disabled={isExecutionActive && !terminalCanCloseActiveSession}
                >
                  <Icon name="trash" className="text-xs" />
                </button>
              )}
          </>
        )}

        {activeOutputTab === OUTPUT_TABS.OUTPUT && (
          <>
            {activeFilterCount > 0 &&
              (onlyStepsFiltered && hiddenOutputCount > 0 ? (
                <button
                  type="button"
                  className="rounded-sm border border-panel-border px-1.5 py-0.5 text-xs text-description-fg hover:text-foreground transition-colors whitespace-nowrap"
                  aria-label={`Show all output steps (${hiddenOutputCount} hidden)`}
                  onClick={onClearOutputFilters}
                >
                  {hiddenOutputCount} hidden · Show all
                </button>
              ) : (
                <button
                  type="button"
                  className="rounded-sm border border-panel-border px-1.5 py-0.5 text-xs text-description-fg hover:text-foreground transition-colors whitespace-nowrap"
                  aria-label="Clear all output filters"
                  onClick={onClearOutputFilters}
                >
                  Filtered · Clear
                </button>
              ))}
            {showChangesButton && !isHeaderMinimal && (
              <PromptChangesButton
                summary={workflowChangeSummary}
                compact={useCompactLabels}
                onClick={onWorkflowView}
                title={workflowChangeSummary.title}
                ariaLabel={workflowChangeSummary.label}
                className="h-(--cy-section-header-button) items-center gap-0.5 rounded-sm px-1 text-xs text-link-fg hover:text-link-active-fg hover:bg-toolbar-hover-bg transition-colors"
                iconClassName="codicon-lg"
              />
            )}
            {/* For screen-reader and keyboard users, so it stays out of sight
                until focused; Alt+L does the same from anywhere. */}
            <button
              type="button"
              className="icon-btn cy-section-header-btn sr-only focus:not-sr-only"
              title={`Read last response (${READ_LAST_RESPONSE_SHORTCUT.label})`}
              aria-keyshortcuts={READ_LAST_RESPONSE_SHORTCUT.label}
              onClick={onReadLastResponse}
            >
              <Icon name="unmute" className="codicon-lg" />
              <span className="sr-only">Read last response</span>
            </button>
            {hasOutput && !isHeaderMinimal && (
              <ExpandCollapseAllDiffsButton
                anyDiffCollapsed={anyDiffCollapsed}
                onExpand={onExpandAllDiffs}
                onCollapse={onCollapseAllDiffs}
                className="icon-btn cy-section-header-btn"
              />
            )}
            {/* Filter, Find and Export sit where the … menu replaces them, so
                crossing the very-narrow tier moves nothing else in the row. */}
            {!showOverflowMenu && (
              <button
                type="button"
                className={`icon-btn cy-section-header-btn relative ${
                  isFilterDrawerOpen
                    ? "text-widget-highlight-fg hover:text-widget-highlight-fg-hover"
                    : ""
                }`}
                title="Filter output"
                data-output-filter-trigger=""
                aria-label={`Filter output${activeFilterCount > 0 ? ` (${activeFilterCount} active)` : ""}`}
                aria-pressed={isFilterDrawerOpen}
                onClick={onToggleFilterDrawer}
              >
                <Icon
                  name={activeFilterCount > 0 ? "filter-filled" : "filter"}
                  className="codicon-lg"
                />
                {activeFilterCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-btn-bg px-0.5 text-xxs font-semibold leading-none text-btn-fg"
                  >
                    {activeFilterCount}
                  </span>
                )}
              </button>
            )}
            {!showOverflowMenu && (
              <button
                type="button"
                className={`icon-btn cy-section-header-btn ${
                  isFindOpen
                    ? "text-widget-highlight-fg hover:text-widget-highlight-fg-hover"
                    : ""
                }`}
                title="Find in output"
                aria-label="Find in output"
                aria-pressed={isFindOpen}
                onClick={onToggleFind}
              >
                <Icon name="search" className="codicon-lg" />
              </button>
            )}
            {!showOverflowMenu && (
              <button
                className="icon-btn cy-section-header-btn"
                id="export-btn"
                title="Export output to markdown"
                aria-label="Export output to markdown"
                onClick={onExport}
                disabled={!hasOutput}
              >
                <Icon name="share" className="codicon-lg" />
              </button>
            )}
            {showOverflowTrigger && (
              <button
                ref={overflowTriggerRef}
                type="button"
                // The menu closes on any document pointerdown, which also
                // closes other open menus. Remember whether it was open so
                // the click that follows toggles it shut, not open again.
                onPointerDown={() => {
                  wasOpenOnPointerDown.current = overflowAnchor !== null;
                }}
                onClick={() => {
                  if (wasOpenOnPointerDown.current || overflowAnchor) {
                    setOverflowAnchor(null);
                  } else {
                    openOverflowMenu();
                  }
                  wasOpenOnPointerDown.current = false;
                }}
                title="More output actions"
                aria-label="More output actions"
                aria-haspopup="menu"
                aria-expanded={overflowAnchor !== null}
                className={`icon-btn cy-section-header-btn ${
                  isFindOpen
                    ? "text-widget-highlight-fg hover:text-widget-highlight-fg-hover"
                    : ""
                }`}
              >
                <Icon name="ellipsis" className="codicon-lg" />
              </button>
            )}
          </>
        )}
        <FocusModeButton
          isFocusMode={isFocusMode}
          onToggle={onToggleFocusMode}
        />
      </div>
      {overflowAnchor && showOverflowTrigger && (
        <ContextMenu
          {...overflowAnchor}
          label="Output actions"
          items={overflowActions}
          onClose={() => setOverflowAnchor(null)}
        />
      )}
    </div>
  );
};
