import React, { useLayoutEffect, useRef } from "react";
import {
  STEP_ATTEMPT_RETRIED_STATUS,
  type StepStatus,
} from "@root/types/DashboardConstants";
import { useIsCoarsePointer } from "@hooks/useMediaQuery";
import { usePresence } from "@hooks/usePresence";
import { useUiStore } from "@store/uiStore";
import { COLLAPSE_ANIMATION_DURATION_MS } from "@utils/panelAnimation";
import type { StepAttemptDisplayStatus } from "@utils/stepAttemptIndex";
import { formatClockDuration } from "@utils/time";
import { CollapsibleRegion } from "../shared/CollapsibleRegion";
import { Icon } from "../shared/Icon";
import { VirtualizedList } from "../shared/VirtualizedList";
import { RunDuration } from "../workflow/RunDuration";
import { IN_OUTPUT_VIEW_TITLE, InOutputViewBar } from "./InOutputView";
import { StatusIcon } from "./StatusIcon";

/** Longer lists render only the rows in view. */
const VIRTUALIZE_ABOVE_ROWS = 50;
/** Match `--cy-step-attempt-row-height`; only used until a row is measured. */
const ROW_HEIGHT_PX = 22;
const COARSE_ROW_HEIGHT_PX = 40;
/** Past the end of the closing transition, so the rows never vanish early. */
const UNMOUNT_ROWS_AFTER_MS = COLLAPSE_ANIMATION_DURATION_MS + 50;
const RETRIED_LABEL = "Retried";

export interface StepAttemptListRow {
  key: string;
  label: string;
  durationSeconds?: number;
  tokenLabel?: string;
  status: StepAttemptDisplayStatus;
  /** Drawn under the row above it. */
  isIndented?: boolean;
  /** What an indented row belongs to, for its accessible name. */
  context?: string;
  /** Marks the row while this output target is in the output pane's view. */
  inViewTargetKey?: string;
}

export interface StepAttemptListHeader {
  /** Names the latest row, e.g. "Retry 3". */
  label: string;
  status: StepStatus;
  /** Set while the latest row runs: its timer counts from here. */
  tickingSince?: number;
  /** How many rows there are, e.g. "4 attempts". */
  countLabel?: string;
}

export interface StepAttemptListProps {
  /** Key of the open state in `uiStore.expandedAttemptListKeys`. */
  listKey: string;
  /** What the list belongs to, for accessible names, e.g. "step 3". */
  itemName: string;
  /** Names the list, e.g. "attempts of step 3". */
  listLabel: string;
  header: StepAttemptListHeader;
  /** Oldest first. */
  rows: readonly StepAttemptListRow[];
  onSelectHeader: () => void;
  onSelectRow: (key: string) => void;
  /** Uses the selected row's text color. */
  isSelected?: boolean;
}

const AttemptStatusIcon: React.FC<{ status: StepAttemptDisplayStatus }> = ({
  status,
}) =>
  status === STEP_ATTEMPT_RETRIED_STATUS ? (
    <Icon
      name="refresh"
      className="shrink-0 opacity-60"
      title={RETRIED_LABEL}
      aria-label={RETRIED_LABEL}
    />
  ) : (
    <StatusIcon status={status} className="shrink-0" animate />
  );

const AttemptRowButton: React.FC<{
  row: StepAttemptListRow;
  onSelect: (key: string) => void;
}> = ({ row, onSelect }) => {
  // A boolean, so scrolling the output re-renders only a row that changes.
  const isInView = useUiStore(
    (state) =>
      row.inViewTargetKey !== undefined &&
      state.outputInViewTargetKeys.includes(row.inViewTargetKey)
  );
  return (
    <button
      type="button"
      className="relative flex h-(--cy-step-attempt-row-height) w-full items-center gap-1.5 px-1.5 text-left hover:bg-list-hover-bg"
      data-in-output-view={isInView ? "true" : undefined}
      title={isInView ? IN_OUTPUT_VIEW_TITLE : undefined}
      onClick={() => onSelect(row.key)}
    >
      {isInView && <InOutputViewBar className="left-0 w-[3px]" />}
      {row.isIndented && (
        <span className="w-[26px] shrink-0 pointer-coarse:w-8" aria-hidden />
      )}
      {row.context && <span className="sr-only">{row.context}, </span>}
      <span className="min-w-0 flex-1 truncate">{row.label}</span>
      {row.durationSeconds !== undefined && (
        <span className="shrink-0 opacity-75">
          {formatClockDuration(row.durationSeconds * 1000)}
        </span>
      )}
      {row.tokenLabel && (
        <span className="shrink-0 opacity-75">{row.tokenLabel}</span>
      )}
      <AttemptStatusIcon status={row.status} />
    </button>
  );
};

/**
 * A closed one-line summary of the latest row, which opens into every row.
 * The caller supplies the container and its context menu.
 */
export const StepAttemptList: React.FC<StepAttemptListProps> = ({
  listKey,
  itemName,
  listLabel,
  header,
  rows,
  onSelectHeader,
  onSelectRow,
  isSelected = false,
}) => {
  const isExpanded = useUiStore((state) =>
    state.expandedAttemptListKeys.has(listKey)
  );
  // A closed list keeps no rows mounted; there can be one under every step.
  const { rendered } = usePresence(isExpanded, UNMOUNT_ROWS_AFTER_MS);
  const toggleAttemptList = useUiStore((state) => state.toggleAttemptList);
  const rowHeight = useIsCoarsePointer() ? COARSE_ROW_HEIGHT_PX : ROW_HEIGHT_PX;
  const scrollRef = useRef<HTMLDivElement>(null);
  const followsNewestRef = useRef(true);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!isExpanded) {
      followsNewestRef.current = true;
    } else if (scroller && followsNewestRef.current) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }, [isExpanded, rows.length]);

  const textColor = isSelected
    ? "text-list-active-fg"
    : "text-description-fg hover:text-foreground";

  return (
    <div className={`text-xxs ${textColor}`}>
      <div className="flex h-(--cy-step-attempt-row-height) items-stretch gap-1">
        <button
          type="button"
          className="flex w-4 shrink-0 items-center justify-center pointer-coarse:w-8"
          aria-expanded={isExpanded}
          aria-label={`${isExpanded ? "Hide" : "Show"} ${listLabel}`}
          onClick={() => toggleAttemptList(listKey)}
        >
          <Icon
            name="chevron-right"
            className={`transition-transform motion-reduce:transition-none ${isExpanded ? "rotate-90" : ""}`}
          />
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
          aria-label={[
            header.label,
            header.status,
            header.countLabel,
            `scroll output of ${itemName}`,
          ]
            .filter(Boolean)
            .join(", ")}
          title="Scroll output to the latest"
          onClick={onSelectHeader}
        >
          <span className="truncate">{header.label}</span>
          {header.tickingSince !== undefined && (
            <>
              <span className="opacity-40">·</span>
              <RunDuration
                durationMs={0}
                tickingSince={header.tickingSince}
                title="Latest attempt duration"
              />
            </>
          )}
          <AttemptStatusIcon status={header.status} />
          {header.countLabel && (
            <>
              <span className="opacity-40">·</span>
              <span className="truncate">{header.countLabel}</span>
            </>
          )}
        </button>
      </div>
      {/* Always mounted, so a list that is already open when its row appears
          does not play the opening motion. */}
      <CollapsibleRegion collapsed={!isExpanded}>
        <div className="overflow-hidden">
          {rendered && (
            <div
              ref={scrollRef}
              role="list"
              aria-label={listLabel}
              className="max-h-[calc(5*var(--cy-step-attempt-row-height)+2px)] overflow-y-auto overscroll-contain rounded-sm border border-panel-border"
              onScroll={(event) => {
                const { scrollHeight, scrollTop, clientHeight } =
                  event.currentTarget;
                followsNewestRef.current =
                  scrollHeight - scrollTop - clientHeight < 2;
              }}
            >
              <VirtualizedList
                items={[...rows]}
                getItemKey={(row) => row.key}
                estimateItemSize={() => rowHeight}
                scrollContainerRef={scrollRef}
                threshold={VIRTUALIZE_ABOVE_ROWS + 1}
                overscan={5}
                renderItem={(row, index) => (
                  <div
                    role="listitem"
                    aria-posinset={index + 1}
                    aria-setsize={rows.length}
                  >
                    <AttemptRowButton row={row} onSelect={onSelectRow} />
                  </div>
                )}
              />
            </div>
          )}
        </div>
      </CollapsibleRegion>
    </div>
  );
};
