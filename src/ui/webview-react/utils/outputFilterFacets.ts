import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_MESSAGE_TYPES,
  type ExecutionState,
  type SubagentSpawnState,
} from "@root/types/DashboardConstants";
import type { CliEvent, ToolCall } from "@root/types/CliOutputTypes";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { formatStepTargetLabel } from "@root/utils/FinalStepLabels";
import {
  assignSubagentOrdinals,
  formatSubagentHandle,
  indexSubagentSpawns,
  resolveSubagentLabel,
  spawnGroupKeys,
  subagentGroupKey,
} from "@root/utils/SubagentAttribution";
import { formatChildRunSelector } from "@root/utils/ChildRunSelector";
import type { WorkflowStep } from "@store/workflowStore";
import {
  getTargetKey,
  outputMessageIdentityKey,
  type OutputMessage,
} from "./outputProjection";
import {
  getVisibleStructuredEvents,
  isRenderableStructuredEvent,
} from "./outputRenderUtils";
import { childRunRowTarget, messageEvents } from "./outputRows";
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
  /** 1 for a direct child of the main agent, 2 for a grandchild, and so on. */
  depth: number;
  /** The spawn call's state; running until the spawn call is seen to settle. */
  state: SubagentSpawnState | undefined;
  rowCount: number;
  targetKey: string;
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

interface FacetInput {
  allMessages: readonly OutputMessage[];
  steps: readonly WorkflowStep[];
  childRunRows?: readonly ChildRunRowData[];
}

/**
 * The drawer's counts, from messages and never from rows, so toggling a filter
 * cannot change them. One linear pass plus a lookup per distinct step target.
 *
 * Approximations against the row builder, which has per-row detail messages
 * do not:
 * - Only structured events count (the rows a harness's tool, bash, edit,
 *   thinking, response and similar events become). A plain-text response, a
 *   prompt, a CLI command line, a script's output and a status line are not
 *   counted, so the Response, Prompt, Script and Status totals can read
 *   lower than the rows they filter.
 * - A subagent's row count is its structured events, spawn cards excluded.
 * - Child attempt tails are never counted, as the filters do not reach them.
 */
export function computeOutputFilterFacets(
  input: FacetInput
): OutputFilterFacets {
  const messages = input.allMessages.filter(
    (message) => message.type === OUTPUT_MESSAGE_TYPES.CLI
  );
  // An activity slice supersedes the aggregate of its own identity.
  const activityIdentities = new Set<string>();
  for (const message of messages) {
    if (message.isActivity)
      activityIdentities.add(outputMessageIdentityKey(message));
  }
  const counted = messages.filter(
    (message) =>
      message.isActivity ||
      !activityIdentities.has(outputMessageIdentityKey(message))
  );

  const spawnEvents = new Map<string, CliEvent>();
  const toolCallKinds = new Map<string, HistoryEventKind>();
  const targetEvents = new Map<string, CliEvent[]>();
  const targetOrder: { key: string; message: OutputMessage }[] = [];
  for (const message of counted) {
    const events = messageEvents(message);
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
  for (const message of counted) {
    const targetKey = getTargetKey(message.target);
    for (const { event } of getVisibleStructuredEvents(
      messageEvents(message)
    )) {
      if (!isRenderableStructuredEvent(event)) continue;
      const kind = structuredEventKind(event, toolCallKind);
      if (kind) {
        let facet = kinds.get(kind);
        if (!facet) {
          facet = { total: 0, byTarget: new Map() };
          kinds.set(kind, facet);
        }
        facet.total += 1;
        facet.byTarget.set(targetKey, (facet.byTarget.get(targetKey) ?? 0) + 1);
      }
      // A spawn card carries the parent's attribution but is its child's
      // header, not one of the child's rows.
      if (event.subagent && kind) {
        const key = `${targetKey}\u0000${subagentGroupKey(event.subagent)}`;
        rowsByGroup.set(key, (rowsByGroup.get(key) ?? 0) + 1);
      }
    }
  }

  const subagents: SubagentFacet[] = [];
  for (const { key: targetKey, message } of targetOrder) {
    const events = targetEvents.get(targetKey) ?? [];
    const ordinals = assignSubagentOrdinals(events);
    if (ordinals.size === 0) continue;
    const handleTarget =
      message.target.kind === FINAL_STEP_PHASES.FINAL_STEP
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
        depth: ordinal.split(".").length,
        state: spawn?.state,
        rowCount: rowsByGroup.get(`${targetKey}\u0000${groupKey}`) ?? 0,
        targetKey,
      });
    }
  }

  const childAttempts: ChildAttemptFacet[] = [];
  for (const row of input.childRunRows ?? []) {
    const target = childRunRowTarget(row, input.steps);
    if (!target) continue;
    const targetKey = getTargetKey(target);
    childAttempts.push({
      key: `${targetKey}:child:${formatChildRunSelector([row.child])}`,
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

  return { kinds, subagents, childAttempts };
}
