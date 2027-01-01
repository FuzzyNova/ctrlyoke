import type {
  OrderedCliHistoryEntry,
  OrderedHistoryEntry,
  OutputActivityEntry,
  OutputExecutionTarget,
  SequenceOrigin,
} from "@root/types/OutputHistoryTypes";
import { withSequenceOrigin } from "@root/utils/OutputSequenceOrigin";
import { hasNoChildRun } from "@root/utils/ChildRunIdentity";
import type { SubWorkflowOutput } from "@root/types/CtrlYokeTypes";
import type { CliOutput, OutputStatusMessage } from "../types/messages";
import type { CliEvent } from "../types/cliEvents";
import {
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  type FinalStepPhase,
} from "../types/messages";
import {
  EXECUTION_PHASES,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_MESSAGE_TYPES,
  STATUS_MESSAGE_SEVERITY,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  PROMPT_TERMINAL_STATUS,
  type OutputMessageType,
  type ExecutionPhase,
} from "@root/types/DashboardConstants";
import {
  activityIdentityKey,
  cliEntryIdentityKey,
  getCliEntryIdentity,
  normalizeStructuredActivityEvents,
  pickOutputAttempt,
  type CliEntryIdentity,
} from "@root/utils/OutputAttemptIdentity";
import { formatTime } from "./outputUtils";
import {
  getSubWorkflowMergeWarning,
  getSubWorkflowWorktreeParts,
} from "./subWorkflowDisplay";

export interface OutputMessageTarget {
  kind: FinalStepPhase;
  index: number;
}

export interface OutputMessage {
  type: OutputMessageType;
  target: OutputMessageTarget;
  timestamp: number;
  sequence?: number;
  /** `sequence` is the webview's own, not the timeline's. */
  localSequence?: boolean;
  data: OutputStatusMessage | CliOutput;
  /** The attempt's prompt, carried from its CLI history entry. */
  prompt?: string;
  attemptIndex?: number;
  runIndex?: number;
  phase?: ExecutionPhase;
  /** True when this is a semantic activity projection rather than an attempt aggregate. */
  isActivity?: boolean;
  /**
   * True for a sub-workflow step's settlement block (D12a). It is the step's
   * own output, not a status-history aggregate, so no status activity at the
   * same target ever stands in for it.
   */
  isSubWorkflowSettlement?: boolean;
  /**
   * Inert stand-in `buildOutputRows` adds for a step that has child rows but no
   * message yet, so the step's section opens. Never produced by a projection.
   */
  isChildRunPlaceholder?: boolean;
  /** The settlement a sub-workflow settlement block renders. */
  subWorkflowOutput?: SubWorkflowOutput;
  activityKey?: string;
  activityKind?: OutputActivityEntry["kind"];
  activityText?: string;
  activityEvents?: CliEvent[];
  /** Aggregate attempt metadata retained for undo/stats while activities render. */
  aggregate?: CliOutput;
}

/**
 * The logical identity of an already-projected `OutputMessage`, in the same
 * key space as `cliEntryIdentityKey`.
 *
 * Aggregate/activity pairing and aggregate suppression both key on this, so it
 * must stay a single function: a target alone is *not* an identity — a step's
 * pre/end-condition scripts and its retries all share its target — and keying
 * either side by target silently discarded whole rows (see the suppression
 * loop in `mapOrderedHistoryEntriesToMessages`).
 */
export function outputMessageIdentityKey(message: OutputMessage): string {
  return cliEntryIdentityKey({
    target:
      message.target.kind === FINAL_STEP_PHASES.QUEUE
        ? { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: message.target.index }
        : {
            kind: FINAL_STEP_PHASES.FINAL_STEP,
            loopIndex: message.target.index,
          },
    runIndex: message.runIndex ?? 0,
    attemptIndex: message.attemptIndex ?? 0,
    phase: message.phase,
  });
}

export function matchesCliEntryIdentity(
  entry: OrderedHistoryEntry,
  identity: CliEntryIdentity
): entry is OrderedCliHistoryEntry {
  return (
    entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
    cliEntryIdentityKey(getCliEntryIdentity(entry)) ===
      cliEntryIdentityKey(identity)
  );
}

/** The local-sequence mark, to spread onto a projection of `source`. */
export function sequenceOrigin(source: SequenceOrigin): SequenceOrigin {
  return source.localSequence ? { localSequence: true } : {};
}

function sortOutputMessages(
  messages: readonly OutputMessage[]
): OutputMessage[] {
  return [...messages].sort(
    (left, right) =>
      left.timestamp - right.timestamp ||
      (left.sequence ?? 0) - (right.sequence ?? 0)
  );
}

export function mapOrderedHistoryEntriesToMessages(
  orderedEntries: readonly OrderedHistoryEntry[],
  activityEntries: readonly OutputActivityEntry[] = []
): OutputMessage[] {
  const aggregateMessages: OutputMessage[] = [];
  const cliMessageIndexByIdentity = new Map<string, number>();

  for (const entry of orderedEntries) {
    switch (entry.kind) {
      case OUTPUT_HISTORY_KINDS.STATUS: {
        const timestampMs = entry.statusMessage.timestamp ?? entry.timestampMs;
        aggregateMessages.push({
          type: OUTPUT_MESSAGE_TYPES.STATUS,
          target: toOutputMessageTarget(entry.target),
          timestamp: timestampMs,
          sequence: entry.sequence,
          ...sequenceOrigin(entry),
          ...pickOutputAttempt(entry),
          data: {
            message: entry.statusMessage.message,
            severity: entry.statusMessage.severity,
            timestamp: formatTime(timestampMs),
            timestampMs,
          },
        });
        break;
      }
      case OUTPUT_HISTORY_KINDS.CLI: {
        const target = toOutputMessageTarget(entry.target);
        const entryIdentity = getCliEntryIdentity(entry);
        const identity = cliEntryIdentityKey(entryIdentity);
        const existingIndex = cliMessageIndexByIdentity.get(identity);
        const message: OutputMessage = {
          type: OUTPUT_MESSAGE_TYPES.CLI,
          target,
          timestamp: entry.timestampMs,
          sequence: entry.sequence,
          ...sequenceOrigin(entry),
          data: entry.cliOutput,
          prompt: entry.prompt,
          attemptIndex: entry.attemptIndex,
          runIndex: entryIdentity.runIndex,
          phase: entry.phase,
        };

        if (existingIndex === undefined) {
          cliMessageIndexByIdentity.set(identity, aggregateMessages.length);
          aggregateMessages.push(message);
        } else {
          const existing = aggregateMessages[existingIndex];
          // Timeline storage records both the initial streaming shell and its
          // final result. They are snapshots of one logical attempt, just like
          // the live store's in-place overlays. Keep the first snapshot's
          // chronological position while projecting the newest payload.
          aggregateMessages[existingIndex] = withSequenceOrigin(
            {
              ...message,
              prompt: message.prompt ?? existing.prompt,
              timestamp: existing.timestamp,
              sequence: existing.sequence,
            },
            existing.localSequence
          );
        }
        break;
      }
      case OUTPUT_HISTORY_KINDS.SUB_WORKFLOW: {
        const output = entry.subWorkflowOutput;
        const details = [
          `${SUB_WORKFLOW_DASHBOARD_LABELS.outcome}: ${output.outcome.status}`,
          // A step that failed before a child run existed has no child run to
          // open, so its message is the only place the reason appears.
          hasNoChildRun(output) && output.outcome.failureMessage
            ? `${SUB_WORKFLOW_DASHBOARD_LABELS.failure}: ${output.outcome.failureMessage}`
            : undefined,
          ...getSubWorkflowWorktreeParts(output.worktree),
        ].filter((value): value is string => value !== undefined);
        aggregateMessages.push({
          type: OUTPUT_MESSAGE_TYPES.STATUS,
          target: toOutputMessageTarget(entry.target),
          timestamp: entry.timestampMs,
          sequence: entry.sequence,
          ...sequenceOrigin(entry),
          isSubWorkflowSettlement: true,
          subWorkflowOutput: output,
          data: {
            message: details.join(" · "),
            // A clean merge is reported quietly; a merge that did not land
            // is a warning even though the step completed (D4e).
            severity:
              output.outcome.status === PROMPT_TERMINAL_STATUS.FAILED ||
              getSubWorkflowMergeWarning(output.worktree)
                ? STATUS_MESSAGE_SEVERITY.WARNING
                : STATUS_MESSAGE_SEVERITY.INFO,
            timestamp: formatTime(entry.timestampMs),
            timestampMs: entry.timestampMs,
          },
        });
        break;
      }
      case OUTPUT_HISTORY_KINDS.RUNTIME:
        break;
    }
  }

  if (activityEntries.length === 0) {
    return sortOutputMessages(aggregateMessages);
  }

  const aggregateByIdentity = new Map<string, OutputMessage>();
  for (const message of aggregateMessages) {
    if (message.type !== OUTPUT_MESSAGE_TYPES.CLI) continue;
    aggregateByIdentity.set(outputMessageIdentityKey(message), message);
  }

  const sortedActivities = [...activityEntries].sort(
    (left, right) =>
      left.timestampMs - right.timestampMs || left.sequence - right.sequence
  );
  const structuredEventsBySlice =
    normalizeStructuredActivityEvents(sortedActivities);

  const projected: OutputMessage[] = [];
  const activityByKey = new Map<string, OutputMessage>();
  for (const activity of sortedActivities) {
    const identityKey = activityIdentityKey(activity);
    const aggregate = aggregateByIdentity.get(identityKey);
    const isStructured = activity.kind === OUTPUT_ACTIVITY_KINDS.STRUCTURED;
    const baseKey = `${identityKey}:${activity.kind}`;
    const events = isStructured
      ? (structuredEventsBySlice.get(activity) ?? [])
      : undefined;
    // Every event this slice carried was merged into a block an earlier slice
    // opened, so the slice has nothing of its own left to draw.
    if (events?.length === 0) continue;
    const previous = projected[projected.length - 1];
    const canCoalesceText =
      (activity.kind === OUTPUT_ACTIVITY_KINDS.TEXT ||
        activity.kind === OUTPUT_ACTIVITY_KINDS.SCRIPT) &&
      previous?.isActivity === true &&
      previous.activityKind === activity.kind &&
      getTargetKey(previous.target) ===
        getTargetKey(toOutputMessageTarget(activity.target)) &&
      (previous.runIndex ?? 0) === (activity.runIndex ?? 0) &&
      (previous.attemptIndex ?? 0) === (activity.attemptIndex ?? 0) &&
      (previous.phase ?? EXECUTION_PHASES.PROMPT) ===
        (activity.phase ?? EXECUTION_PHASES.PROMPT);
    // Structured slices are keyed by sequence and so are always distinct;
    // only coalescing text/script deltas re-enters an existing message.
    const activityKey = canCoalesceText
      ? (previous.activityKey ?? baseKey)
      : `${baseKey}:${activity.sequence}`;
    const existing = activityByKey.get(activityKey);
    if (existing) {
      existing.activityText = `${existing.activityText ?? ""}${activity.text ?? ""}`;
      existing.aggregate = aggregate?.data as CliOutput | undefined;
      existing.prompt = aggregate?.prompt;
      continue;
    }

    const message: OutputMessage = {
      type:
        activity.kind === OUTPUT_ACTIVITY_KINDS.STATUS
          ? OUTPUT_MESSAGE_TYPES.STATUS
          : OUTPUT_MESSAGE_TYPES.CLI,
      target: toOutputMessageTarget(activity.target),
      timestamp: activity.timestampMs,
      sequence: activity.sequence,
      ...sequenceOrigin(activity),
      data:
        activity.kind === OUTPUT_ACTIVITY_KINDS.STATUS
          ? {
              message: activity.text ?? "",
              // This message replaces the aggregate `OrderedStatusHistoryEntry`
              // for the same target below, so the activity's own severity is
              // the only one that reaches the row. Hardcoding info here painted
              // every warning and error — "Execution failed" included — blue.
              severity: activity.severity ?? STATUS_MESSAGE_SEVERITY.INFO,
              timestamp: formatTime(activity.timestampMs),
              timestampMs: activity.timestampMs,
            }
          : (aggregate?.data ?? {
              structured: { events: [], metadata: {} },
              elapsed: 0,
              isStreaming: true,
              timestampMs: activity.timestampMs,
              runIndex: activity.runIndex,
              attemptIndex: activity.attemptIndex,
            }),
      prompt: aggregate?.prompt,
      attemptIndex: activity.attemptIndex,
      runIndex: activity.runIndex,
      phase: activity.phase,
      isActivity: true,
      activityKey,
      activityKind: activity.kind,
      activityText: activity.text,
      activityEvents: events,
      aggregate: aggregate?.data as CliOutput | undefined,
    };
    activityByKey.set(activityKey, message);
    projected.push(message);
  }

  // A CLI aggregate is superseded only by the activities that actually stand in
  // for it, so this is keyed by full identity. Keying it by target dropped an
  // aggregate whose own identity produced no activity at all while a *sibling*
  // identity under the same target did: a pre/end-condition script that exits
  // silently streams no chunk, so its row — command, exit code, verdict — was
  // erased by the AI response's activities at the same step.
  //
  // Status activities stay target-keyed: a status may name no attempt, so
  // target is the whole of the identity every status has.
  const cliActivityIdentities = new Set<string>();
  const statusActivityTargets = new Set<string>();
  for (const message of projected) {
    if (!message.isActivity || !message.activityKind) continue;
    if (message.activityKind === OUTPUT_ACTIVITY_KINDS.STATUS) {
      statusActivityTargets.add(getTargetKey(message.target));
    } else {
      cliActivityIdentities.add(outputMessageIdentityKey(message));
    }
  }
  for (const aggregate of aggregateMessages) {
    if (
      aggregate.type === OUTPUT_MESSAGE_TYPES.CLI &&
      cliActivityIdentities.has(outputMessageIdentityKey(aggregate))
    ) {
      continue;
    }
    if (
      aggregate.type === OUTPUT_MESSAGE_TYPES.STATUS &&
      !aggregate.isSubWorkflowSettlement &&
      statusActivityTargets.has(getTargetKey(aggregate.target))
    ) {
      continue;
    }
    projected.push(aggregate);
  }

  return sortOutputMessages(projected);
}

export function toOutputMessageTarget(
  target: OutputExecutionTarget
): OutputMessageTarget {
  return target.kind === FINAL_STEP_PHASES.QUEUE
    ? { kind: FINAL_STEP_PHASES.QUEUE, index: target.stepIndex }
    : { kind: FINAL_STEP_PHASES.FINAL_STEP, index: target.loopIndex };
}

export function getTargetKey(target: OutputMessageTarget): string {
  return `${target.kind}:${target.index}`;
}

interface NamedStep {
  name?: string;
}

/** The authored name of the step an output belongs to, if it has one. */
export function getOutputTargetStepName(
  target: OutputMessageTarget,
  steps: readonly NamedStep[],
  finalStep: NamedStep | null
): string | undefined {
  const step =
    target.kind === FINAL_STEP_PHASES.FINAL_STEP
      ? finalStep
      : steps[target.index];
  return step?.name?.trim() || undefined;
}
