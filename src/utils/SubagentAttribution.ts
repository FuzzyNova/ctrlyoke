import type {
  CliEvent,
  SubagentAttribution,
  SubagentSpawn,
  ToolCall,
} from "../types/CliOutputTypes";
import { CLI_EVENT_TYPES } from "../types/DashboardConstants";
import { formatFinalPassLabel } from "./FinalStepLabels";

/** Group key of the main agent's own (unattributed) events. */
const PARENT_GROUP_KEY = "parent";

/** Stable key for the spawn group that produced an event. */
export function subagentGroupKey(
  attribution: SubagentAttribution | undefined
): string {
  return attribution
    ? JSON.stringify([
        attribution.parentToolCallId,
        attribution.agentId ?? null,
      ])
    : PARENT_GROUP_KEY;
}

export function sameSubagentGroup(left: CliEvent, right: CliEvent): boolean {
  return subagentGroupKey(left.subagent) === subagentGroupKey(right.subagent);
}

/** The spawn description a TOOL_CALL event carries, if it is a spawn. */
function spawnOf(event: CliEvent): { id: string; spawn: SubagentSpawn } | null {
  if (event.type !== CLI_EVENT_TYPES.TOOL_CALL) return null;
  const call = event.data as ToolCall;
  return call.id && call.subagentSpawn
    ? { id: call.id, spawn: call.subagentSpawn }
    : null;
}

/** Spawn TOOL_CALL events by tool-call id; later events replace earlier ones. */
export function indexSubagentSpawns(
  events: Iterable<CliEvent>,
  into: Map<string, CliEvent> = new Map()
): Map<string, CliEvent> {
  for (const event of events) {
    const spawn = spawnOf(event);
    if (spawn) into.set(spawn.id, event);
  }
  return into;
}

/**
 * The name a user recognizes a subagent by: the child's own label (Copilot
 * `agentDisplayName`, Codex `agent_nickname`, Antigravity `Role`), else the
 * spawn's description, else its agent type, else a short id.
 */
export function resolveSubagentLabel(
  attribution: SubagentAttribution,
  spawn: SubagentSpawn | undefined
): string {
  const child = spawn?.children?.find(
    (item) => item.agentId === attribution.agentId
  );
  const id = attribution.agentId ?? attribution.parentToolCallId;
  return (
    child?.label || spawn?.description || spawn?.agentType || id.slice(0, 8)
  );
}

/**
 * The group keys one spawn call's rows are attributed to. A multi-child spawn
 * has one group per child. A spawn with no listed children owns the first
 * attributed group its rows used (Claude's workflow journal carries an
 * `agentId`), else `[id, null]`. `assignSubagentOrdinals` and the spawn card's
 * Hide toggle both read this, so they name the same keys the rows carry.
 */
export function spawnGroupKeys(
  spawnId: string,
  spawn: SubagentSpawn,
  firstAttributedGroupKey?: string
): string[] {
  const children = spawn.children ?? [];
  if (children.length === 0) {
    return [
      firstAttributedGroupKey ??
        subagentGroupKey({ parentToolCallId: spawnId }),
    ];
  }
  return children.map((child) =>
    subagentGroupKey({ parentToolCallId: spawnId, agentId: child.agentId })
  );
}

/**
 * Ordinals by `subagentGroupKey`: `"3"` for the third spawned group of a step
 * target, `"3.1"` for the first group spawned inside it. Every child of a
 * multi-child spawn is its own group and takes its own ordinal.
 *
 * Pass one target's events in message order. Spawn calls number their groups
 * in the order the calls appear, wherever the children's own rows sit; groups
 * seen only through attributed rows (no spawn call yet) follow, in order of
 * first appearance. Filter state must key on the group key, never on these,
 * because a rewind that deletes an earlier spawn shifts them.
 */
export function assignSubagentOrdinals(
  events: readonly CliEvent[]
): Map<string, string> {
  const ordinals = new Map<string, string>();
  const nextIndexByParent = new Map<string, number>();
  const assign = (groupKey: string, parentGroupKey: string): void => {
    if (ordinals.has(groupKey)) return;
    const next = (nextIndexByParent.get(parentGroupKey) ?? 0) + 1;
    nextIndexByParent.set(parentGroupKey, next);
    const parentOrdinal = ordinals.get(parentGroupKey);
    ordinals.set(
      groupKey,
      parentOrdinal ? `${parentOrdinal}.${next}` : `${next}`
    );
  };
  const firstAttributedGroup = new Map<string, string>();
  for (const event of events) {
    if (
      event.subagent &&
      !firstAttributedGroup.has(event.subagent.parentToolCallId)
    ) {
      firstAttributedGroup.set(
        event.subagent.parentToolCallId,
        subagentGroupKey(event.subagent)
      );
    }
  }
  const seenSpawns = new Set<string>();
  for (const event of events) {
    const spawn = spawnOf(event);
    if (!spawn || seenSpawns.has(spawn.id)) continue;
    seenSpawns.add(spawn.id);
    const parentGroupKey = subagentGroupKey(event.subagent);
    for (const groupKey of spawnGroupKeys(
      spawn.id,
      spawn.spawn,
      firstAttributedGroup.get(spawn.id)
    )) {
      assign(groupKey, parentGroupKey);
    }
  }
  // Groups whose spawn call was never seen. Their parent is the group of the
  // spawn call when we know it, else the main agent.
  const spawnEvents = indexSubagentSpawns(events);
  for (const event of events) {
    if (!event.subagent) continue;
    const groupKey = subagentGroupKey(event.subagent);
    if (ordinals.has(groupKey)) continue;
    assign(
      groupKey,
      subagentGroupKey(
        spawnEvents.get(event.subagent.parentToolCallId)?.subagent
      )
    );
  }
  return ordinals;
}

/** `#3` or `#3.1`: the short handle shown inside a step's own output. */
export function formatSubagentShortHandle(ordinal: string): string {
  return `#${ordinal}`;
}

/**
 * Full handle, `Step 2 · #3`, or `Final Step Pass 1 · #3` for a final-step
 * pass (`passNumber` is 1-based). Spaces on purpose: nothing accepts it as an
 * identifier.
 */
export function formatSubagentHandle(
  target: { stepIndex: number } | { passNumber: number },
  ordinal: string
): string {
  const where =
    "passNumber" in target
      ? formatFinalPassLabel(target.passNumber)
      : `Step ${target.stepIndex + 1}`;
  return `${where} · ${formatSubagentShortHandle(ordinal)}`;
}
