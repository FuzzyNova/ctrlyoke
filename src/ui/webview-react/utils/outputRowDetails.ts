import {
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
  formatChildRunAttemptLabel,
} from "@root/types/DashboardConstants";
import { formatStepTargetLabel } from "@root/utils/FinalStepLabels";
import { getHarnessModelDisplayName } from "@root/utils/ModelConstants";
import { getHarnessDisplayName } from "../types/messages";
import type {
  CliHeaderRow,
  OutputRenderRow,
  SubWorkflowHeaderRow,
} from "./outputRows";
import {
  formatExecutionBadge,
  formatScriptConditionLabel,
} from "./outputUtils";
import { formatDuration, formatTimestamp } from "./time";

/** Sub-second operations would read "0s" through `formatDuration`. */
function formatElapsed(durationMs: number): string {
  return durationMs < 1000
    ? `${Math.max(0, Math.round(durationMs))}ms`
    : formatDuration(durationMs);
}

/**
 * Details of a row, one line each: when it started, how long the operation
 * took, and which step it belongs to. Shown in the output context menu's
 * Copy Details row rather than as a hover tooltip, which kept covering the text
 * under a resting pointer. Undefined when the row has no timing to show. A
 * step header describes the whole step instead (see `describeCliHeader`).
 */
export function describeRowDetails(row: OutputRenderRow): string[] | undefined {
  if (row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER) {
    return describeCliHeader(row);
  }
  if (row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER) {
    return describeSubWorkflowHeader(row);
  }
  let timestamp: number | undefined;
  let completedTimestamp: number | undefined;
  if (row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT) {
    ({ timestamp, completedTimestamp } = row.event);
  } else if (row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE) {
    timestamp = row.timestampMs;
  }
  if (timestamp === undefined) return undefined;

  const lines = [`Started: ${formatTimestamp(timestamp)}`];
  if (completedTimestamp !== undefined) {
    lines.push(`Took: ${formatElapsed(completedTimestamp - timestamp)}`);
  }
  lines.push(
    formatStepTargetLabel(
      row.target.kind === FINAL_STEP_PHASES.FINAL_STEP,
      row.target.index
    )
  );
  return lines;
}

/**
 * Everything a step header shows, whatever the header itself has room for: a
 * narrow pane drops the timestamp, shortens the change link and clips the
 * harness/model, so the Copy Details row is where all of it stays readable.
 */
function describeCliHeader(row: CliHeaderRow): string[] {
  const { output } = row;
  const lines: string[] = [];
  if (output.timestampMs) {
    lines.push(`Started: ${formatTimestamp(output.timestampMs)}`);
  }
  const title =
    formatScriptConditionLabel(output.source, row.attemptIndex) ??
    row.stepName?.trim();
  lines.push(title ? `${row.stepLabel} · ${title}` : row.stepLabel);
  const executionBadge = formatExecutionBadge(row.runIndex, row.attemptIndex);
  if (executionBadge) lines.push(executionBadge);

  const { harness, model } = output.structured?.metadata ?? {};
  lines.push(...describeHarnessModel(harness, model));

  const changes = row.promptUndo?.summary;
  if (changes && changes.total > 0) lines.push(changes.title);
  return lines;
}

/**
 * A workflow step's header, the same way: its start time (the header shows
 * none), step, attempt, and the harness and model its child last ran with.
 */
function describeSubWorkflowHeader(row: SubWorkflowHeaderRow): string[] {
  const { child } = row;
  const lines: string[] = [];
  if (child.startedAt) {
    lines.push(`Started: ${formatTimestamp(child.startedAt)}`);
  }
  const title = row.stepName?.trim();
  lines.push(title ? `${row.stepLabel} · ${title}` : row.stepLabel);
  if (row.showAttempt) {
    lines.push(formatChildRunAttemptLabel(child.child.attempt));
  }
  lines.push(
    ...describeHarnessModel(child.ranWith?.harness, child.ranWith?.model)
  );
  return lines;
}

function describeHarnessModel(
  harness: string | undefined,
  model: string | undefined
): string[] {
  const lines: string[] = [];
  if (harness) lines.push(`Harness: ${getHarnessDisplayName(harness)}`);
  if (model) {
    const modelLabel = harness
      ? getHarnessModelDisplayName(harness, model)
      : model;
    lines.push(
      `Model: ${modelLabel === model ? model : `${modelLabel} (${model})`}`
    );
  }
  return lines;
}
