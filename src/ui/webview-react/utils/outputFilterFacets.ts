import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  HISTORY_EVENT_KINDS,
  OUTPUT_MESSAGE_TYPES,
  STATUS_MESSAGE_SEVERITY,
  StepOutputTextMode,
  type ExecutionState,
  type SubagentSpawnState,
} from "@root/types/DashboardConstants";
import type { CliEvent, ToolCall } from "@root/types/CliOutputTypes";
import type { CliOutput } from "@/types/messages";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { formatStepTargetLabel } from "@root/utils/FinalStepLabels";
import { SCRIPT_EVENT_KIND_BY_SOURCE } from "@root/utils/HistoryEventKinds";
import { getStepOutputText } from "@root/utils/StepOutputText";
import {
  assignSubagentOrdinals,
  formatSubagentHandle,
  indexSubagentSpawns,
  resolveSubagentLabel,
  spawnGroupKeys,
  subagentGroupKey,
} from "@root/utils/SubagentAttribution";
import type { WorkflowStep } from "@store/workflowStore";
import {
  getTargetKey,
  outputMessageIdentityKey,
  type OutputMessage,
} from "./outputProjection";
import {
  getVisibleStructuredEvents,
  isRenderableStructuredEvent,
  isScriptOutput,
} from "./outputRenderUtils";
import {
  childOutputKey,
  childRunRowTarget,
  getMessageAttemptKey,
  messageEvents,
} from "./outputRows";
import { indexToolCallKinds, structuredEventKind } from "./outputRowEventKind";

/** Event counts of one kind: overall and per step target (`getTargetKey`). */
export interface KindFacet {
  total: number;
  byTarget: ReadonlyMap<string, number>;
}

export interface SubagentFacet {
  groupKey: string;
  /** The harness's own name for the subagent. */
  name: string;
  /** `Step 2 · #3`, or `Final Step Pass 1 · #3`. */
  handle: string;
  /** `3` or `3.1`; render it with `formatSubagentShortHandle`. */
  ordinal: string;
  /** `Step 2` or `Final Step Pass 1`: the step the subagent belongs to. */
  stepLabel: string;
  /** 1 for a direct child of the main agent, 2 for a grandchild, and so on. */
  depth: number;
  /** The spawn call's state; running until the spawn call is seen to settle. */
  state: SubagentSpawnState | undefined;
  rowCount: number;
  targetKey: string;
  /** The attempt that holds the spawn card. */
  attemptKey?: string;
}

export interface ChildAttemptFacet {
  /** `${targetKey}:child:${selector}`, the key `hiddenChildOutputKeys` holds. */
  key: string;
  targetKey: string;
  /** `Step 2` or `Final Step Pass 1`. */
  stepHandle: string;
  name: string;
  attempt: number;
  state: ExecutionState;
}

export interface OutputFilterFacets {
  /** Only kinds that occur are present. */
  kinds: ReadonlyMap<HistoryEventKind, KindFacet>;
  /** In spawn order within each step, steps in message order. */
  subagents: readonly SubagentFacet[];
  childAttempts: readonly ChildAttemptFacet[];
}

export const EMPTY_OUTPUT_FILTER_FACETS: OutputFilterFacets = {
  kinds: new Map(),
  subagents: [],
  childAttempts: [],
};

interface MessageFacetInput {
  allMessages: readonly OutputMessage[];
}

interface ChildFacetInput {
  steps: readonly WorkflowStep[];
  childRunRows?: readonly ChildRunRowData[];
}

type FacetInput = MessageFacetInput & ChildFacetInput;

/** Adds one row of `kind` to the totals. */
function countKind(
  kinds: Map<
    HistoryEventKind,
    { total: number; byTarget: Map<string, number> }
  >,
  kind: HistoryEventKind,
  targetKey: string
): void {
  let facet = kinds.get(kind);
  if (!facet) {
    facet = { total: 0, byTarget: new Map() };
    kinds.set(kind, facet);
  }
  facet.total += 1;
  facet.byTarget.set(targetKey, (facet.byTarget.get(targetKey) ?? 0) + 1);
}

/**
 * The drawer's counts, from messages and never from rows, so toggling a filter
 * cannot change them. Linear in the messages, with `messageEvents` read once
 * per message. This mirrors the conditions `buildOutputRows` emits rows under:
 * structured events, an attempt's prompt and CLI command line (once per
 * attempt), script output and verdict rows, non-error status lines and plain
 * responses.
 *
 * Approximations against the row builder, which has per-row detail messages
 * do not:
 * - A script's response is counted once however many rows it wraps to, and a
 *   response still streaming counts only once it has text.
 * - A subagent's row count is its structured events, spawn cards excluded.
 * - Child attempt tails are never counted, as the filters do not reach them.
 */
export function computeMessageFacets(
  input: MessageFacetInput
): Pick<OutputFilterFacets, "kinds" | "subagents"> {
  // An activity slice supersedes the aggregate of its own identity.
  const activityIdentities = new Set<string>();
  for (const message of input.allMessages) {
    if (message.type === OUTPUT_MESSAGE_TYPES.CLI && message.isActivity) {
      activityIdentities.add(outputMessageIdentityKey(message));
    }
  }
  const counted: { message: OutputMessage; events: readonly CliEvent[] }[] = [];
  const statuses: OutputMessage[] = [];
  for (const message of input.allMessages) {
    if (message.type === OUTPUT_MESSAGE_TYPES.STATUS) {
      if (
        !message.isChildRunPlaceholder &&
        !message.isSubWorkflowSettlement &&
        (message.data as { severity?: string }).severity !==
          STATUS_MESSAGE_SEVERITY.ERROR
      ) {
        statuses.push(message);
      }
      continue;
    }
    if (message.type !== OUTPUT_MESSAGE_TYPES.CLI) continue;
    if (
      !message.isActivity &&
      activityIdentities.has(outputMessageIdentityKey(message))
    ) {
      continue;
    }
    counted.push({ message, events: messageEvents(message) });
  }

  const spawnEvents = new Map<string, CliEvent>();
  const toolCallKinds = new Map<string, HistoryEventKind>();
  const targetEvents = new Map<string, CliEvent[]>();
  const targetOrder: { key: string; message: OutputMessage }[] = [];
  // Where each spawn call sits, and where each group's rows start, which
  // stands in for a call that is not seen.
  const spawnAttemptKeys = new Map<string, string | undefined>();
  const groupAttemptKeys = new Map<string, string | undefined>();
  for (const { message, events } of counted) {
    for (const event of events) {
      if (event.type === CLI_EVENT_TYPES.TOOL_CALL) {
        const call = event.data as ToolCall;
        if (call.id && call.subagentSpawn && !spawnAttemptKeys.has(call.id)) {
          spawnAttemptKeys.set(call.id, getMessageAttemptKey(message));
        }
      }
      if (event.subagent) {
        const groupKey = subagentGroupKey(event.subagent);
        if (!groupAttemptKeys.has(groupKey)) {
          groupAttemptKeys.set(groupKey, getMessageAttemptKey(message));
        }
      }
    }
    indexSubagentSpawns(events, spawnEvents);
    indexToolCallKinds(events, toolCallKinds);
    const key = getTargetKey(message.target);
    let list = targetEvents.get(key);
    if (!list) {
      list = [];
      targetEvents.set(key, list);
      targetOrder.push({ key, message });
    }
    for (const event of events) list.push(event);
  }

  const kinds = new Map<
    HistoryEventKind,
    { total: number; byTarget: Map<string, number> }
  >();
  const rowsByGroup = new Map<string, number>();
  const toolCallKind = (id: string) => toolCallKinds.get(id);
  // An attempt's prompt and command line are leading chrome: one row each, on
  // the attempt's first slice, however many slices it streams as.
  const attemptsWithPrompt = new Set<string>();
  const attemptsWithCommand = new Set<string>();
  const attemptsWithVerdict = new Set<string>();
  for (const { message, events } of counted) {
    const targetKey = getTargetKey(message.target);
    const output = message.data as CliOutput;
    const aggregate = message.aggregate ?? output;
    const scriptish = isScriptOutput(output);
    const scriptKind =
      scriptish && output.source
        ? SCRIPT_EVENT_KIND_BY_SOURCE[output.source]
        : undefined;
    const attemptKey = outputMessageIdentityKey(message);

    if (message.prompt && !scriptish && !attemptsWithPrompt.has(attemptKey)) {
      attemptsWithPrompt.add(attemptKey);
      countKind(kinds, HISTORY_EVENT_KINDS.PROMPT, targetKey);
    }
    const cliCommand = output.cliCommand ?? aggregate.cliCommand;
    if (cliCommand && !attemptsWithCommand.has(attemptKey)) {
      attemptsWithCommand.add(attemptKey);
      countKind(
        kinds,
        scriptKind ?? HISTORY_EVENT_KINDS.CLI_COMMAND,
        targetKey
      );
    }
    if (
      scriptKind &&
      aggregate.scriptVerdict &&
      !attemptsWithVerdict.has(attemptKey)
    ) {
      attemptsWithVerdict.add(attemptKey);
      countKind(kinds, scriptKind, targetKey);
    }

    let structuredCount = 0;
    for (const { event } of getVisibleStructuredEvents(events)) {
      if (!isRenderableStructuredEvent(event)) continue;
      structuredCount += 1;
      const kind = structuredEventKind(event, toolCallKind);
      if (kind) countKind(kinds, kind, targetKey);
      // A spawn card carries the parent's attribution but is its child's
      // header, not one of the child's rows.
      if (event.subagent && kind) {
        const key = `${targetKey}\u0000${subagentGroupKey(event.subagent)}`;
        rowsByGroup.set(key, (rowsByGroup.get(key) ?? 0) + 1);
      }
    }

    // Text with no structured events is a plain response (or, for a script,
    // its output rows).
    if (structuredCount === 0) {
      const hasText = message.isActivity
        ? !!message.activityText
        : (scriptish && !!output.scriptOutput) ||
          !!getStepOutputText(
            { output, scriptOutput: output.scriptOutput },
            StepOutputTextMode.TRANSCRIPT
          );
      if (hasText) {
        countKind(kinds, scriptKind ?? HISTORY_EVENT_KINDS.RESPONSE, targetKey);
      }
    }
  }
  for (const message of statuses) {
    countKind(kinds, HISTORY_EVENT_KINDS.STATUS, getTargetKey(message.target));
  }

  const subagents: SubagentFacet[] = [];
  for (const { key: targetKey, message } of targetOrder) {
    const events = targetEvents.get(targetKey) ?? [];
    const ordinals = assignSubagentOrdinals(events);
    if (ordinals.size === 0) continue;
    const isFinal = message.target.kind === FINAL_STEP_PHASES.FINAL_STEP;
    const stepLabel = formatStepTargetLabel(isFinal, message.target.index);
    const handleTarget = isFinal
      ? { passNumber: message.target.index + 1 }
      : { stepIndex: message.target.index };
    const attributions = new Map<string, CliEvent["subagent"]>();
    for (const event of events) {
      if (event.subagent) {
        attributions.set(subagentGroupKey(event.subagent), event.subagent);
      }
    }
    // Groups named by a spawn call but with no rows yet still list.
    for (const event of events) {
      const call =
        event.type === CLI_EVENT_TYPES.TOOL_CALL
          ? (event.data as ToolCall)
          : undefined;
      if (!call?.id || !call.subagentSpawn) continue;
      const spawnId = call.id;
      const children = call.subagentSpawn.children ?? [];
      spawnGroupKeys(spawnId, call.subagentSpawn).forEach((groupKey, index) => {
        if (!attributions.has(groupKey)) {
          attributions.set(groupKey, {
            parentToolCallId: spawnId,
            agentId: children[index]?.agentId,
          });
        }
      });
    }
    for (const [groupKey, ordinal] of ordinals) {
      const attribution = attributions.get(groupKey);
      if (!attribution) continue;
      const spawnEvent = spawnEvents.get(attribution.parentToolCallId);
      const spawn = (spawnEvent?.data as ToolCall | undefined)?.subagentSpawn;
      subagents.push({
        groupKey,
        name: resolveSubagentLabel(attribution, spawn),
        handle: formatSubagentHandle(handleTarget, ordinal),
        ordinal,
        stepLabel,
        depth: ordinal.split(".").length,
        state: spawn?.state,
        rowCount: rowsByGroup.get(`${targetKey}\u0000${groupKey}`) ?? 0,
        targetKey,
        attemptKey:
          spawnAttemptKeys.get(attribution.parentToolCallId) ??
          groupAttemptKeys.get(groupKey),
      });
    }
  }

  return { kinds, subagents };
}

/**
 * The groups that contain `subagent`: every other subagent of its step whose
 * ordinal is a dotted prefix of its own (`3` for `3.1`). Hiding one of them
 * hides the subagent's spawn card.
 */
export function subagentAncestorKeys(
  subagents: readonly SubagentFacet[],
  subagent: SubagentFacet
): string[] {
  return subagents
    .filter(
      (other) =>
        other.targetKey === subagent.targetKey &&
        subagent.ordinal.startsWith(`${other.ordinal}.`)
    )
    .map((other) => other.groupKey);
}

/** One entry per child attempt row; its own memo, as the rows rarely change. */
export function computeChildAttemptFacets(
  input: ChildFacetInput
): readonly ChildAttemptFacet[] {
  const childAttempts: ChildAttemptFacet[] = [];
  for (const row of input.childRunRows ?? []) {
    const target = childRunRowTarget(row, input.steps);
    if (!target) continue;
    const targetKey = getTargetKey(target);
    childAttempts.push({
      key: childOutputKey(targetKey, row),
      targetKey,
      stepHandle: formatStepTargetLabel(
        target.kind === FINAL_STEP_PHASES.FINAL_STEP,
        target.index
      ),
      name: row.name,
      attempt: row.child.attempt,
      state: row.executionState,
    });
  }
  return childAttempts;
}

export function computeOutputFilterFacets(
  input: FacetInput
): OutputFilterFacets {
  return {
    ...computeMessageFacets(input),
    childAttempts: computeChildAttemptFacets(input),
  };
}
