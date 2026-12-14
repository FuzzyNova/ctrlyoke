import {
  CLI_EVENT_TYPES,
  OUTPUT_ROW_KINDS,
  OUTPUT_SUBAGENT_SCOPES,
  type OutputSubagentScope,
} from "@root/types/DashboardConstants";
import type { CliEvent, ToolCall } from "@root/types/CliOutputTypes";
import type { CliOutput as CliOutputType } from "../types/cliEvents";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { indexSubagentSpawns } from "@root/utils/SubagentAttribution";
import { normalizeCliEvents } from "@root/utils/CliEventNormalizer";
import type { OutputMessage } from "./outputProjection";
import {
  createSubagentResolver,
  decideOutputFilter,
  messageEvents,
  type OutputRenderRow,
} from "./outputRows";
import {
  indexToolCallKinds,
  outputRowEventKind,
  structuredEventKind,
} from "./outputRowEventKind";

/**
 * The filters that decide which events the pane shows, as a copy or an export
 * sees them. `hiddenChildOutputKeys` hides a child run's latest-output rows,
 * which live outside the parent's messages, so it only counts toward "is a
 * filter active" here: it never removes an event from a message.
 */
export interface OutputContentFilters {
  hiddenEventKinds: ReadonlySet<HistoryEventKind>;
  subagentScope: OutputSubagentScope;
  hiddenSubagentKeys: ReadonlySet<string>;
  hiddenChildOutputKeys: ReadonlySet<string>;
}

/** True when a kind, scope, subagent or child-output filter is on. */
export function hasActiveContentFilters(
  filters: OutputContentFilters | undefined
): filters is OutputContentFilters {
  return (
    !!filters &&
    (filters.hiddenEventKinds.size > 0 ||
      filters.subagentScope !== OUTPUT_SUBAGENT_SCOPES.ALL ||
      filters.hiddenSubagentKeys.size > 0 ||
      filters.hiddenChildOutputKeys.size > 0)
  );
}

/**
 * Whether a part of a step that has no event of its own (its prompt, a script
 * command, plain response text) is hidden. The main agent produced it, so
 * only the kind and the scope can hide it. Same decision as the pane's rows.
 */
export function isOutputPartHidden(
  kind: HistoryEventKind,
  filters: OutputContentFilters | undefined
): boolean {
  return (
    hasActiveContentFilters(filters) &&
    !!decideOutputFilter(kind, false, [], filters)
  );
}

/**
 * A key that survives re-normalization, which rebuilds merged events as new
 * objects: the type plus whatever names the event (call id, command, path or
 * text). Undefined for an event with nothing to name it by.
 */
function eventSignature(event: CliEvent): string | undefined {
  const data = event.data as unknown as Record<string, unknown>;
  const name = [
    data.id,
    data.toolCallId,
    data.command,
    data.path,
    data.text,
  ].find((value) => typeof value === "string" && value);
  return name === undefined ? undefined : `${event.type}:${String(name)}`;
}

export type OutputMessageEventFilter = (output: CliOutputType) => CliOutputType;

/**
 * Builds a function that drops the structured events the filters hide from a
 * step's output, for Copy All and the export. It makes the same decision as
 * the pane (`decideOutputFilter`), so the two cannot drift. Returns the output
 * itself when nothing is hidden, otherwise a copy, so a text cache keyed by the
 * output (`getStepAssistantTextForCopy`) never serves unfiltered text for it.
 *
 * `shownRows` are the rows the pane renders. A hidden row that is among them
 * sits in a run the user expanded, so its event is kept. Export passes none:
 * expanded runs are view state and do not affect an export.
 */
export function createOutputMessageFilter(
  messages: readonly OutputMessage[],
  filters: OutputContentFilters | undefined,
  shownRows?: readonly OutputRenderRow[]
): OutputMessageEventFilter {
  if (!hasActiveContentFilters(filters)) return (output) => output;

  const spawnEvents = new Map<string, CliEvent>();
  const toolCallKinds = new Map<string, HistoryEventKind>();
  for (const message of messages) {
    const events = messageEvents(message);
    indexSubagentSpawns(events, spawnEvents);
    indexToolCallKinds(events, toolCallKinds);
  }
  const resolver = createSubagentResolver(spawnEvents, () => []);
  const toolCallKind = (id: string) => toolCallKinds.get(id);
  const isHidden = (event: CliEvent): boolean =>
    !!decideOutputFilter(
      structuredEventKind(event, toolCallKind),
      event.type === CLI_EVENT_TYPES.TOOL_CALL &&
        !!(event.data as ToolCall).subagentSpawn,
      event.subagent ? resolver.chain(event.subagent) : [],
      filters
    );

  const expandedEvents = new Set<CliEvent>();
  const expandedSignatures = new Set<string>();
  for (const row of shownRows ?? []) {
    if (
      row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
      row.isChildLatestEvent ||
      outputRowEventKind(row, toolCallKind) === undefined ||
      !isHidden(row.event)
    ) {
      continue;
    }
    expandedEvents.add(row.event);
    const signature = eventSignature(row.event);
    if (signature) expandedSignatures.add(signature);
  }

  return (output) => {
    const events = output.structured?.events;
    if (!events?.length) return output;
    const normalized = normalizeCliEvents(events);
    const kept = normalized.filter((event) => {
      if (!isHidden(event)) return true;
      const signature = eventSignature(event);
      return (
        expandedEvents.has(event) ||
        (signature !== undefined && expandedSignatures.has(signature))
      );
    });
    if (kept.length === normalized.length) return output;
    return {
      ...output,
      structured: { ...output.structured, events: kept },
    } as CliOutputType;
  };
}
