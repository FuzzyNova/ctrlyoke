import React, { useCallback } from "react";
import { OUTPUT_FILTERED_RUN_REASONS } from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { formatSubagentShortHandle } from "@root/utils/SubagentAttribution";
import {
  EVENT_KIND_BADGES,
  EVENT_KIND_LABELS,
} from "@utils/historyEventKindOptions";
import { SUBAGENT_ROW_INDENT_PX, type FilteredRunRow } from "@utils/outputRows";
import { SUBAGENT_LABEL_PREFIX } from "./SubagentSpawnOutput";

interface FilteredRunRowViewProps {
  row: FilteredRunRow;
  /** Shows or hides the run's rows; the button is omitted without it. */
  onToggleExpanded?: (rowKey: string) => void;
  /** The pinned copy above the stream carries no buttons. */
  isStickyCopy?: boolean;
}

function eventCountLabel(count: number): string {
  return `${count} ${count === 1 ? "event" : "events"}`;
}

/** The hidden kinds, most frequent first (ties keep the taxonomy's order). */
function sortedKindCounts(
  kindCounts: FilteredRunRow["kindCounts"]
): Array<[HistoryEventKind, number]> {
  return (Object.entries(kindCounts) as Array<[HistoryEventKind, number]>)
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1]);
}

/**
 * One fixed-height line standing in for a run of rows the output filters hide
 * (`FILTERED_RUN_ROW_HEIGHT`). It never wraps: a narrow pane clips the
 * trailing kinds of the breakdown instead.
 */
export const FilteredRunRowView: React.FC<FilteredRunRowViewProps> = ({
  row,
  onToggleExpanded,
  isStickyCopy = false,
}) => {
  const handleToggle = useCallback(
    () => onToggleExpanded?.(row.key),
    [onToggleExpanded, row.key]
  );
  const isSubagentStub = row.reason === OUTPUT_FILTERED_RUN_REASONS.SUBAGENT;
  const handle =
    row.subagent?.ordinal !== undefined
      ? ` ${formatSubagentShortHandle(row.subagent.ordinal)}`
      : "";
  const hiddenEvents = `${row.hiddenCount} hidden ${row.hiddenCount === 1 ? "event" : "events"}`;
  const toggleLabel = `${row.expanded ? "Hide" : "Show"} ${hiddenEvents}`;

  let summary: React.ReactNode;
  if (row.expanded) {
    summary = <span>{hiddenEvents} shown</span>;
  } else if (isSubagentStub && row.subagent) {
    summary = (
      <span>
        {SUBAGENT_LABEL_PREFIX}
        {row.subagent.label}
        {handle} · hidden · {eventCountLabel(row.hiddenCount)}
      </span>
    );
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
      className="flex h-7 items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-description-fg"
      style={
        row.depth > 0
          ? { marginLeft: `${row.depth * SUBAGENT_ROW_INDENT_PX}px` }
          : undefined
      }
      data-filtered-run-reason={row.reason}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {summary}
      </span>
      {onToggleExpanded && !isStickyCopy && (
        <button
          type="button"
          className="shrink-0 rounded-sm border border-btn-border px-2 py-px text-xs leading-4 text-link-fg hover:bg-toolbar-hover-bg hover:text-link-active-fg"
          aria-label={toggleLabel}
          aria-expanded={row.expanded}
          onClick={handleToggle}
        >
          {row.expanded ? "Hide" : "Show"}
        </button>
      )}
    </div>
  );
};
