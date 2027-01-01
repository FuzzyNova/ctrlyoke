import React, { useCallback } from "react";
import { OUTPUT_FILTERED_RUN_REASONS } from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import {
  EVENT_KIND_BADGES,
  EVENT_KIND_LABELS,
} from "@utils/historyEventKindOptions";
import { SUBAGENT_ROW_INDENT_PX, type FilteredRunRow } from "@utils/outputRows";
import { OutputVisibilityButton } from "./OutputVisibilityButton";
import { SubagentStrip } from "./SubagentStrip";

interface FilteredRunRowViewProps {
  row: FilteredRunRow;
  /** Shows or hides the run's rows; the button is omitted without it. */
  onToggleExpanded?: (rowKey: string) => void;
  /** The pinned copy above the stream carries no buttons. */
  isStickyCopy?: boolean;
  /** Subagents the user hid, so a single-group stub's strip can read it. */
  hiddenSubagentKeys?: ReadonlySet<string>;
  /** Hides or shows subagents; `rowKey` names the row the click came from. */
  onSubagentHiddenChange?: (
    groupKeys: readonly string[],
    hidden: boolean,
    rowKey: string
  ) => void;
}

function eventCountLabel(count: number): string {
  return `${count} ${count === 1 ? "event" : "events"}`;
}

/** The hidden kinds, most frequent first (the sort is stable, so ties keep first-seen order). */
function sortedKindCounts(
  kindCounts: FilteredRunRow["kindCounts"]
): Array<[HistoryEventKind, number]> {
  return (Object.entries(kindCounts) as Array<[HistoryEventKind, number]>)
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1]);
}

/**
 * Stands in for a run of rows the output filters hide, or for one event the
 * user hid by itself (`Hidden [Bash] event`). It is one line, or two
 * when it has a subagent strip and is narrower than 40em: the strip, then the
 * breakdown. `filteredRunRowHeight` applies the same rule, so change both
 * together. Neither line wraps: trailing kinds that don't fit are clipped.
 */
export const FilteredRunRowView: React.FC<FilteredRunRowViewProps> = ({
  row,
  onToggleExpanded,
  isStickyCopy = false,
  hiddenSubagentKeys,
  onSubagentHiddenChange,
}) => {
  const handleToggle = useCallback(
    () => onToggleExpanded?.(row.key),
    [onToggleExpanded, row.key]
  );
  const isSubagentStub = row.reason === OUTPUT_FILTERED_RUN_REASONS.SUBAGENT;
  const isEventStub = row.reason === OUTPUT_FILTERED_RUN_REASONS.EVENT;
  const subagent = row.subagent;
  const subagentHidden =
    !!subagent &&
    (isSubagentStub || !!hiddenSubagentKeys?.has(subagent.groupKey));
  const handleSubagentHiddenChange = useCallback(
    (hidden: boolean) => {
      if (subagent)
        onSubagentHiddenChange?.([subagent.groupKey], hidden, row.key);
    },
    [onSubagentHiddenChange, row.key, subagent]
  );
  const hiddenEvents = `${row.hiddenCount} hidden ${row.hiddenCount === 1 ? "event" : "events"}`;
  let toggleLabel = `${row.expanded ? "Hide" : "Show"} ${hiddenEvents}`;

  let summary: React.ReactNode;
  if (isEventStub) {
    const [[kind]] = sortedKindCounts(row.kindCounts);
    toggleLabel = `Show hidden ${EVENT_KIND_LABELS[kind]} event`;
    summary = (
      <>
        <span>Hidden</span>
        <span className={`rounded-sm px-1 ${EVENT_KIND_BADGES[kind]}`}>
          {EVENT_KIND_LABELS[kind]}
        </span>
        <span>event</span>
      </>
    );
  } else if (row.expanded) {
    summary = <span>{hiddenEvents} shown</span>;
  } else if (isSubagentStub) {
    summary = <span>{eventCountLabel(row.hiddenCount)}</span>;
  } else {
    summary = (
      <>
        <span className="shrink-0">{row.hiddenCount} hidden</span>
        {sortedKindCounts(row.kindCounts).map(([kind, count]) => (
          <span
            key={kind}
            data-filtered-run-kind={kind}
            className="flex shrink-0 items-center gap-1"
          >
            <span aria-hidden="true">·</span>
            <span className={`rounded-sm px-1 ${EVENT_KIND_BADGES[kind]}`}>
              {EVENT_KIND_LABELS[kind]} {count}
            </span>
          </span>
        ))}
      </>
    );
  }

  return (
    <div
      className="@container text-xs text-description-fg"
      style={
        row.depth > 0
          ? { marginLeft: `${row.depth * SUBAGENT_ROW_INDENT_PX}px` }
          : undefined
      }
      data-filtered-run-reason={row.reason}
    >
      <div
        className={`flex h-[calc(4em/3+12px)] items-center gap-2 overflow-hidden whitespace-nowrap${subagent ? " @max-[40em]:h-[calc(8em/3+18px)] @max-[40em]:flex-col @max-[40em]:items-stretch @max-[40em]:justify-center @max-[40em]:gap-1" : ""}`}
      >
        {subagent && (
          <SubagentStrip
            label={subagent.label}
            ordinal={subagent.ordinal}
            hidden={subagentHidden}
            onHiddenChange={
              onSubagentHiddenChange ? handleSubagentHiddenChange : undefined
            }
            isStickyCopy={isStickyCopy}
            className="max-w-[60%] shrink-0 @max-[40em]:max-w-full"
          />
        )}
        <div
          className={`flex min-w-0 flex-1 items-center gap-2${subagent ? " @max-[40em]:flex-none" : ""}`}
        >
          {/* Wraps into a clipped second line, so a narrow pane drops whole
          trailing kinds instead of cutting a badge mid-word. */}
          <span className="flex h-[calc(4em/3)] min-w-0 flex-1 flex-wrap items-center gap-x-1 overflow-hidden">
            {summary}
          </span>
          {onToggleExpanded && !isStickyCopy && (
            <OutputVisibilityButton
              aria-label={toggleLabel}
              // Showing a single event removes this row, so nothing expands.
              aria-expanded={isEventStub ? undefined : row.expanded}
              onClick={handleToggle}
            >
              {row.expanded ? "Hide" : "Show"}
            </OutputVisibilityButton>
          )}
        </div>
      </div>
    </div>
  );
};
