import React from "react";
import type { OutputRenderRow } from "@utils/outputRows";
import { isPagedStructuredEventType } from "@root/utils/RunViewPaging";
import {
  OUTPUT_ROW_KINDS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
} from "@root/types/DashboardConstants";
import { CLI_EVENT_TYPES } from "@/types/messages";
import { getStepIdentityBarStyle } from "@components/output/outputStyles";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { OutputBookmarkOutline } from "@components/output/OutputBookmarkOutline";

const OUTPUT_SCROLL_SEEK_TEXT_PLACEHOLDER_MIN_CHARS = 1200;

/** Why a row shows the placeholder instead of its content. */
export const SCROLL_SEEK_PLACEHOLDER_REASONS = {
  /** Skipped while a fast scroll is in progress. */
  RENDERING: "rendering",
  /** A paged run view row whose body has not arrived yet. */
  LOADING: "loading",
} as const;
export type ScrollSeekPlaceholderReason =
  (typeof SCROLL_SEEK_PLACEHOLDER_REASONS)[keyof typeof SCROLL_SEEK_PLACEHOLDER_REASONS];

const SCROLL_SEEK_PLACEHOLDER_VERBS: Record<
  ScrollSeekPlaceholderReason,
  string
> = {
  [SCROLL_SEEK_PLACEHOLDER_REASONS.RENDERING]: "Rendering",
  [SCROLL_SEEK_PLACEHOLDER_REASONS.LOADING]: "Loading",
};

export function getWheelDeltaPixels(
  event: React.WheelEvent<HTMLDivElement>
): number {
  switch (event.deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      return event.deltaY * 16;
    case WheelEvent.DOM_DELTA_PAGE:
      return event.deltaY * event.currentTarget.clientHeight;
    default:
      return event.deltaY;
  }
}

function getScrollSeekRowLabel(row: OutputRenderRow): string {
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      if (row.diff) {
        return row.diff.renderPlan.viewType === "split"
          ? "Diff"
          : "Unified diff";
      }
      if (row.toolCall) {
        return "Tool call";
      }
      return row.event.type;
    case OUTPUT_ROW_KINDS.CLI_HEADER:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER:
      return row.stepLabel;
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
      return "Command";
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND:
      return "Script command";
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
      return "Response";
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
      return "Script output";
    case OUTPUT_ROW_KINDS.PROMPT:
      return "Prompt";
    case OUTPUT_ROW_KINDS.STATUS:
      return "Status";
    case OUTPUT_ROW_KINDS.STATS:
      return "Stats";
    case OUTPUT_ROW_KINDS.SCRIPT_VERDICT:
      return "Script verdict";
    case OUTPUT_ROW_KINDS.ERROR:
      return "Error";
    case OUTPUT_ROW_KINDS.STEP_ANCHOR:
      return "Step";
    case OUTPUT_ROW_KINDS.STEP_HIDDEN:
      return "Hidden step";
    case OUTPUT_ROW_KINDS.FILTERED_RUN:
      return "Hidden events";
    case OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER:
      return "Parallel group";
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD:
      return SUB_WORKFLOW_DASHBOARD_LABELS.childRowSearchLabel;
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL:
      return row.label;
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW:
      return SUB_WORKFLOW_DASHBOARD_LABELS.liveOutput;
    case OUTPUT_ROW_KINDS.FINAL_STEP_LABEL:
      return row.label;
    case OUTPUT_ROW_KINDS.HEADLESS_APPROVAL:
      return "Tool approval";
  }
}

export function shouldRenderScrollSeekPlaceholder(
  row: OutputRenderRow
): boolean {
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
      return row.text.length >= OUTPUT_SCROLL_SEEK_TEXT_PLACEHOLDER_MIN_CHARS;
    case OUTPUT_ROW_KINDS.HEADLESS_APPROVAL:
      return false;
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      if (row.diff || row.toolCall) {
        return true;
      }

      if (isPagedStructuredEventType(row.event.type)) {
        return true;
      }

      switch (row.event.type) {
        case CLI_EVENT_TYPES.TEXT:
        case CLI_EVENT_TYPES.THINKING:
        case CLI_EVENT_TYPES.TERMINAL_OUTPUT: {
          const data = row.event.data as { text?: string };
          return (
            (data.text?.length ?? 0) >=
            OUTPUT_SCROLL_SEEK_TEXT_PLACEHOLDER_MIN_CHARS
          );
        }
        default:
          return false;
      }
    default:
      return false;
  }
}

export const OutputScrollSeekPlaceholder: React.FC<{
  row: OutputRenderRow;
  bookmark?: OutputBookmark;
  height: number;
  reason?: ScrollSeekPlaceholderReason;
}> = ({
  row,
  bookmark,
  height,
  reason = SCROLL_SEEK_PLACEHOLDER_REASONS.RENDERING,
}) => (
  <div
    className="px-2 py-1 text-(length:--cy-output-font-size-xs) text-description-fg"
    data-step-color-bar={row.stepColor ? "true" : undefined}
    data-placeholder-reason={reason}
    style={{
      height: `${Math.max(1, height)}px`,
      contain: "layout paint style",
      position: bookmark ? "relative" : undefined,
      ...(row.stepColor ? getStepIdentityBarStyle(row.stepColor) : undefined),
    }}
  >
    <div className="h-full min-h-6 rounded-sm border border-panel-border bg-sidebar-bg/40 px-2 py-1 overflow-hidden">
      <span className="opacity-80">
        {SCROLL_SEEK_PLACEHOLDER_VERBS[reason]} {getScrollSeekRowLabel(row)}...
      </span>
    </div>
    {bookmark && <OutputBookmarkOutline bookmark={bookmark} />}
  </div>
);
