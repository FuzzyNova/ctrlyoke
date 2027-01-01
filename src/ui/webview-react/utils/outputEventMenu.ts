/** The output menu's entries that act on the one event under the pointer. */
import type { ContextMenuEntry } from "@components/shared/ContextMenu";
import {
  OUTPUT_FILTERED_RUN_REASONS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { copyBuiltFromOutputs } from "./copyBuiltFromOutputs";
import { outputEventKey } from "./hiddenEventKeys";
import { EVENT_KIND_LABELS } from "./historyEventKindOptions";
import { getOutputEventCopyText } from "./outputEventCopy";
import {
  outputRowEventKind,
  type ToolCallKindLookup,
} from "./outputRowEventKind";
import type { FilteredRunRow, OutputRenderRow } from "./outputRows";

export interface OutputEventMenuActions {
  /** Hides one event, by its `outputEventKey`. */
  hideEvent: (eventKey: string) => void;
  /** Shows or folds what a stub row stands for, by the stub's key. */
  toggleStub: (stubKey: string) => void;
  /** Hides or shows a kind in the event type filter. */
  toggleEventKind: (kind: HistoryEventKind) => void;
}

interface OutputEventEntriesOptions {
  /** The row under the pointer. */
  row: OutputRenderRow | undefined;
  hiddenEventKinds: readonly HistoryEventKind[];
  toolCallKind: ToolCallKindLookup;
  actions: OutputEventMenuActions;
}

export interface OutputEventEntries {
  copy: ContextMenuEntry;
  visibility: ContextMenuEntry;
  kind: ContextMenuEntry;
}

const NO_EVENT_TITLE = "No event under the pointer";
const CHILD_RUN_TITLE = "Open the child run to hide this";
const NEVER_HIDDEN_TITLE = "This kind of line can't be hidden";

function isStub(row: OutputRenderRow | undefined): row is FilteredRunRow {
  return row?.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN;
}

/** The one event `row` shows or stands for; undefined for several. */
function singleEventRow(
  row: OutputRenderRow | undefined
): OutputRenderRow | undefined {
  if (!isStub(row)) return row;
  return row.hiddenCount === 1 ? row.hiddenRows?.[0] : undefined;
}

/** The only kind among a stub's events, if they share one. */
function stubKind(stub: FilteredRunRow): HistoryEventKind | undefined {
  const kinds = Object.keys(stub.kindCounts) as HistoryEventKind[];
  return kinds.length === 1 ? kinds[0] : undefined;
}

function unavailable(
  label: string,
  icon: string,
  disabledTitle: string
): ContextMenuEntry {
  return { label, icon, disabled: true, disabledTitle, onClick: () => {} };
}

function buildCopyEntry(row: OutputRenderRow | undefined): ContextMenuEntry {
  const label = "Copy Event";
  const icon = "codicon-copy";
  const eventRow = singleEventRow(row);
  if (!eventRow) {
    return unavailable(
      label,
      icon,
      row ? "Show these events to copy one of them" : NO_EVENT_TITLE
    );
  }
  if (!getOutputEventCopyText(eventRow)) {
    return unavailable(label, icon, "No event text to copy here");
  }
  return {
    label,
    icon,
    disabled: false,
    title: "The event's full text, including any output that is collapsed",
    onClick: () =>
      void copyBuiltFromOutputs((resolve) =>
        getOutputEventCopyText(eventRow, resolve)
      ),
  };
}

function buildVisibilityEntry(
  row: OutputRenderRow | undefined,
  kind: HistoryEventKind | undefined,
  { hideEvent, toggleStub }: OutputEventMenuActions
): ContextMenuEntry {
  if (isStub(row)) {
    const verb = row.expanded ? "Hide" : "Show";
    return {
      label: `${verb} ${row.hiddenCount === 1 ? "Event" : "Events"}`,
      icon: row.expanded ? "codicon-eye-closed" : "codicon-eye",
      disabled: false,
      onClick: () => toggleStub(row.key),
    };
  }
  const label = "Hide Event";
  const icon = "codicon-eye-closed";
  if (!row) return unavailable(label, icon, NO_EVENT_TITLE);
  if (kind === undefined) {
    return unavailable(
      label,
      icon,
      isChildRunRow(row) ? CHILD_RUN_TITLE : NEVER_HIDDEN_TITLE
    );
  }
  return {
    label,
    icon,
    disabled: false,
    title: "Hide only this event, in this run",
    onClick: () => hideEvent(outputEventKey(row.key)),
  };
}

function buildKindEntry(
  row: OutputRenderRow | undefined,
  kind: HistoryEventKind | undefined,
  hiddenEventKinds: readonly HistoryEventKind[],
  { toggleEventKind }: OutputEventMenuActions
): ContextMenuEntry {
  if (kind === undefined) {
    let title = NEVER_HIDDEN_TITLE;
    if (!row) title = NO_EVENT_TITLE;
    else if (isStub(row)) title = "These events are of several types";
    else if (isChildRunRow(row)) title = CHILD_RUN_TITLE;
    return unavailable("Hide All Events of This Type", "codicon-filter", title);
  }
  const hidden = hiddenEventKinds.includes(kind);
  const kindLabel = EVENT_KIND_LABELS[kind];
  return {
    label: `${hidden ? "Show" : "Hide"} All ${kindLabel} Events`,
    icon: "codicon-filter",
    disabled: false,
    title: `${hidden ? "Checks" : "Clears"} ${kindLabel} in the output filter, which applies to every run`,
    onClick: () => toggleEventKind(kind),
  };
}

/** Drawn from a child run, which the parent's filters never reach. */
function isChildRunRow(row: OutputRenderRow): boolean {
  return (
    !!row.isChildLatestEvent ||
    row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW
  );
}

/**
 * **Copy Event**, **Hide Event**, and **Hide All … Events** for the row under
 * the pointer. On a stub the middle one shows what it hides instead, and on a
 * kind the filter already hides (a run the user expanded) the last one shows
 * that kind again.
 */
export function buildOutputEventEntries({
  row,
  hiddenEventKinds,
  toolCallKind,
  actions,
}: OutputEventEntriesOptions): OutputEventEntries {
  let kind: HistoryEventKind | undefined;
  if (isStub(row)) {
    // A hidden subagent's events are not hidden for their type.
    kind =
      row.reason === OUTPUT_FILTERED_RUN_REASONS.SUBAGENT
        ? undefined
        : stubKind(row);
  } else if (row && !isChildRunRow(row)) {
    kind = outputRowEventKind(row, toolCallKind);
  }
  return {
    copy: buildCopyEntry(row),
    visibility: buildVisibilityEntry(row, kind, actions),
    kind: buildKindEntry(row, kind, hiddenEventKinds, actions),
  };
}
