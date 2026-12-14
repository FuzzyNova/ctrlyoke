import {
  EXECUTION_STATES,
  OUTPUT_ROW_KINDS,
  SCRIPT_OUTPUT_SOURCES,
  STATUS_MESSAGE_SEVERITY,
  type OutputRowKind,
} from "@root/types/DashboardConstants";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { OutputMessageTarget } from "./outputProjection";
import type { ErrorRow, OutputRenderRow } from "./outputRows";

/** How many of a running child's latest events its live window draws. */
export const CHILD_LIVE_WINDOW_EVENTS = 4;

/**
 * Rows that frame a step's output rather than being part of it. A child's
 * event is never one of these: its step header and usage footer describe the
 * child's own step, which the parent's summary already covers. A settled
 * script block keeps its footer (`STATS`), which carries the exit code.
 */
const FRAMING_ROW_KINDS: ReadonlySet<OutputRowKind> = new Set([
  OUTPUT_ROW_KINDS.STEP_ANCHOR,
  OUTPUT_ROW_KINDS.STEP_HIDDEN,
  OUTPUT_ROW_KINDS.FILTERED_RUN,
  OUTPUT_ROW_KINDS.FINAL_STEP_LABEL,
  OUTPUT_ROW_KINDS.CLI_HEADER,
  OUTPUT_ROW_KINDS.STATS,
  OUTPUT_ROW_KINDS.ATTEMPT_GROUP_SUMMARY,
  OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER,
  OUTPUT_ROW_KINDS.HEADLESS_APPROVAL,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW,
]);

function isFraming(row: OutputRenderRow): boolean {
  return FRAMING_ROW_KINDS.has(row.rowKind);
}

function isScriptBlockRow(row: OutputRenderRow): boolean {
  return row.rowKind === OUTPUT_ROW_KINDS.STATS || !isFraming(row);
}

/**
 * The namespace of a child attempt's latest-event rows in the parent's row
 * list. Their keys, and the diff, tool-call, Bash and script-output state
 * keyed by them, are the child build's own keys under this prefix, so the
 * child's `queue:0` never collides with the parent's.
 */
export function childLatestKeyPrefix(childKey: string): string {
  return `${childKey}:latest:`;
}

/**
 * The entries of a parent-keyed expansion map that belong under `prefix`,
 * keyed as the child's own build knows them.
 */
export function withoutKeyPrefix<V>(
  map: ReadonlyMap<string, V> | undefined,
  prefix: string
): Map<string, V> {
  const local = new Map<string, V>();
  for (const [key, value] of map ?? [])
    if (key.startsWith(prefix)) local.set(key.slice(prefix.length), value);
  return local;
}

function isErrorRow(row: OutputRenderRow): boolean {
  return (
    row.rowKind === OUTPUT_ROW_KINDS.ERROR ||
    (row.rowKind === OUTPUT_ROW_KINDS.STATUS &&
      row.status.severity === STATUS_MESSAGE_SEVERITY.ERROR)
  );
}

/**
 * Event rows grouped into events: one row each, except a script's output,
 * which the build cuts into bounded slices of one event.
 */
function splitEvents(rows: readonly OutputRenderRow[]): OutputRenderRow[][] {
  const events: OutputRenderRow[][] = [];
  for (const row of rows) {
    const previous = events[events.length - 1];
    if (
      row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT &&
      !row.isFirstSegment &&
      previous?.[previous.length - 1]?.rowKind ===
        OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
    )
      previous.push(row);
    else events.push([row]);
  }
  return events;
}

/**
 * Built rows grouped into the blocks they frame: an attempt's rows, from the
 * row flagged `groupStart` to the one flagged `groupEnd`. A row outside
 * any attempt (a status line) is a block of its own.
 */
function splitBlocks(rows: readonly OutputRenderRow[]): OutputRenderRow[][] {
  const blocks: OutputRenderRow[][] = [];
  let open: OutputRenderRow[] | null = null;
  for (const row of rows) {
    if (row.groupStart) {
      open = [];
      blocks.push(open);
    }
    if (open) open.push(row);
    else blocks.push([row]);
    if (row.groupEnd) open = null;
  }
  return blocks.filter((block) => block.some((row) => !isFraming(row)));
}

function hasRowKind(block: readonly OutputRenderRow[], kind: OutputRowKind) {
  return block.some((row) => row.rowKind === kind);
}

function isConditionBlock(block: readonly OutputRenderRow[]): boolean {
  const header = block.find(
    (row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER
  );
  if (!header || header.rowKind !== OUTPUT_ROW_KINDS.CLI_HEADER) return false;
  return (
    header.output.source === SCRIPT_OUTPUT_SOURCES.END_CONDITION ||
    header.output.source === SCRIPT_OUTPUT_SOURCES.PRE_CONDITION
  );
}

function lastEvent(rows: readonly OutputRenderRow[]): OutputRenderRow[] {
  return splitEvents(rows.filter((row) => !isFraming(row))).pop() ?? [];
}

/** A built row moved into the parent: namespaced, and part of the parent's step. */
function adoptRow(
  row: OutputRenderRow,
  prefix: string,
  target: OutputMessageTarget
): OutputRenderRow {
  const adopted: OutputRenderRow = {
    ...row,
    key: `${prefix}${row.key}`,
    target,
    groupStart: false,
    groupEnd: false,
    // Activity slices are attributed to the child's steps and anchor the
    // child's streaming view; neither means anything in the parent.
    activityKey: undefined,
    activityFirst: undefined,
    activityLabel: undefined,
    activityName: undefined,
    activityStepType: undefined,
    stepColor: undefined,
    isChildLatestEvent: true,
  };
  switch (adopted.rowKind) {
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      if (adopted.diffKeyBase !== undefined)
        adopted.diffKeyBase = `${prefix}${adopted.diffKeyBase}`;
      if (adopted.diff)
        adopted.diff = { ...adopted.diff, key: `${prefix}${adopted.diff.key}` };
      break;
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
      if (adopted.tailToggle)
        adopted.tailToggle = {
          ...adopted.tailToggle,
          key: `${prefix}${adopted.tailToggle.key}`,
        };
      break;
    case OUTPUT_ROW_KINDS.PROMPT:
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND:
      // No step header sits above it here.
      adopted.followsHeader = false;
      break;
  }
  return adopted;
}

/**
 * A running child's live window: its last few events, from the rows its own
 * view would build for the tail of its output.
 */
export function selectChildLiveRows(
  builtRows: readonly OutputRenderRow[],
  prefix: string,
  target: OutputMessageTarget
): OutputRenderRow[] {
  return splitEvents(builtRows.filter((row) => !isFraming(row)))
    .slice(-CHILD_LIVE_WINDOW_EVENTS)
    .flat()
    .map((row) => adoptRow(row, prefix, target));
}

/**
 * What a child that has stopped ended with, from the rows its own view would
 * build for the tail of its output:
 *
 * - its last error, with the event before it, so the parent shows what the
 *   child was doing when it failed;
 * - a condition script's whole block (command, output, verdict) after the
 *   last event of the attempt before it, normally the response it checked;
 * - a script step's whole block, exit line included;
 * - otherwise its last event, normally the final response.
 *
 * A failed child whose output ends without an error row gets one from its
 * recorded failure.
 *
 * The rows are read-only: they are flagged `isChildLatestEvent`, which drops
 * file undo, and the child build has no workspace snapshot, undo record or
 * change actions.
 */
export function selectChildSettledRows(
  builtRows: readonly OutputRenderRow[],
  child: ChildRunRowData,
  prefix: string,
  target: OutputMessageTarget
): OutputRenderRow[] {
  const events = splitEvents(builtRows.filter((row) => !isFraming(row)));
  const lastRow = events[events.length - 1]?.[0];
  let selected: OutputRenderRow[];
  if (lastRow && isErrorRow(lastRow)) {
    let previous = events.length - 2;
    while (previous >= 0 && isErrorRow(events[previous][0])) previous--;
    selected = [...(previous >= 0 ? events[previous] : []), lastRow];
  } else {
    selected = selectLastBlock(builtRows);
    if (
      child.executionState === EXECUTION_STATES.ERROR &&
      child.failureMessage
    ) {
      const failure: ErrorRow = {
        key: "failure",
        rowKind: OUTPUT_ROW_KINDS.ERROR,
        target,
        errorMessage: child.failureMessage,
        estimateSize: 32,
      };
      selected = [...selected, failure];
    }
  }
  return selected.map((row) => adoptRow(row, prefix, target));
}

function selectLastBlock(builtRows: readonly OutputRenderRow[]) {
  const blocks = splitBlocks(builtRows);
  const last = blocks[blocks.length - 1];
  if (!last) return [];
  if (isConditionBlock(last)) {
    const condition = last.find(
      (row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER
    );
    const before =
      condition?.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER &&
      condition.output.source === SCRIPT_OUTPUT_SOURCES.END_CONDITION
        ? blocks
            .slice(0, -1)
            .reverse()
            .find((block) => {
              const header = block.find(
                (row) => row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER
              );
              return (
                header?.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER &&
                header.output.source === undefined &&
                header.target.kind === condition.target.kind &&
                header.target.index === condition.target.index &&
                header.runIndex === condition.runIndex &&
                header.attemptIndex === condition.attemptIndex
              );
            })
        : undefined;
    return [
      ...(before ? lastEvent(before) : []),
      ...last.filter(isScriptBlockRow),
    ];
  }
  if (hasRowKind(last, OUTPUT_ROW_KINDS.SCRIPT_COMMAND))
    return last.filter(isScriptBlockRow);
  return lastEvent(last);
}
