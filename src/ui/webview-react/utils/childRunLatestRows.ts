import {
  EXECUTION_STATES,
  OUTPUT_ROW_KINDS,
  STATUS_MESSAGE_SEVERITY,
  type OutputRowKind,
} from "@root/types/DashboardConstants";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { OutputMessageTarget } from "./outputProjection";
import type { ErrorRow, OutputRenderRow } from "./outputRows";

/**
 * Rows that frame a step's output rather than being part of it. A child's
 * latest event is never one of these: its step header and usage footer
 * describe the child's own step, which the parent's summary already covers.
 */
const FRAMING_ROW_KINDS: ReadonlySet<OutputRowKind> = new Set([
  OUTPUT_ROW_KINDS.STEP_ANCHOR,
  OUTPUT_ROW_KINDS.STEP_HIDDEN,
  OUTPUT_ROW_KINDS.FINAL_STEP_LABEL,
  OUTPUT_ROW_KINDS.CLI_HEADER,
  OUTPUT_ROW_KINDS.STATS,
  OUTPUT_ROW_KINDS.ATTEMPT_GROUP_SUMMARY,
  OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER,
  OUTPUT_ROW_KINDS.HEADLESS_APPROVAL,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
  OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
]);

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
 * The rows that make up the event ending at `end`: one row, or every slice of
 * a script's output, which the build cuts into bounded rows of one block.
 */
function eventRowsEndingAt(
  rows: readonly OutputRenderRow[],
  end: number
): OutputRenderRow[] {
  let start = end;
  for (;;) {
    const row = rows[start];
    if (row.rowKind !== OUTPUT_ROW_KINDS.SCRIPT_OUTPUT || row.isFirstSegment)
      break;
    if (rows[start - 1]?.rowKind !== OUTPUT_ROW_KINDS.SCRIPT_OUTPUT) break;
    start--;
  }
  return rows.slice(start, end + 1);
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
 * The child's latest event, from the rows its own view would build for the
 * tail of its output: the last row that is not framing. When that is an error,
 * or the child failed, the error comes with the last event before it, so the
 * parent shows what the child was doing when it failed. A failed child whose
 * output ends without an error row gets one from its recorded failure.
 *
 * The rows are read-only: they are flagged `isChildLatestEvent`, which drops
 * file undo, and the child build has no workspace snapshot, undo record or
 * change actions.
 */
export function selectChildLatestRows(
  builtRows: readonly OutputRenderRow[],
  child: ChildRunRowData,
  prefix: string,
  target: OutputMessageTarget
): OutputRenderRow[] {
  const events = builtRows.filter((row) => !FRAMING_ROW_KINDS.has(row.rowKind));
  const lastIndex = events.length - 1;
  const last = events[lastIndex];
  let selected: OutputRenderRow[];
  if (last && isErrorRow(last)) {
    let previous = lastIndex - 1;
    while (previous >= 0 && isErrorRow(events[previous])) previous--;
    selected = [
      ...(previous >= 0 ? eventRowsEndingAt(events, previous) : []),
      last,
    ];
  } else {
    selected = last ? eventRowsEndingAt(events, lastIndex) : [];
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
