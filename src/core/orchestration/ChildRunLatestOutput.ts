import {
  TIMELINE_EVENT_TYPES,
  type CliOutputChunkAppendedEvent,
  type CliOutputEventsAppendedEvent,
  type CliOutputRecordedEvent,
  type ScriptExecutionRecordedEvent,
  type StatusMessageRecordedEvent,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
} from "../../types/WorkflowTimelineTypes";
import type { ChildRunLatestOutput } from "../../types/WebviewMessageTypes";
import { getCliEntryKey } from "./OutputHistoryTimelineAdapter";
import type { OutputHistoryTimelineAdapter } from "./OutputHistoryTimelineAdapter";

/**
 * Structured events the window keeps. Only the child's last row or two are
 * shown, but a tool call's start and its result arrive in different slices
 * and are paired across them, so the window holds a few operations, not one.
 */
const WINDOW_EVENTS = 12;
/** Streamed text (script output, raw-text harnesses) the window keeps. */
const WINDOW_TEXT_CHARS = 16 * 1024;

/** The timeline lines the tracker reads; everything else is skipped unparsed. */
export const CHILD_LATEST_OUTPUT_EVENT_TYPES = [
  TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
  TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
  TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
  TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED,
  TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
] as const;

type WindowEvent =
  | CliOutputRecordedEvent
  | CliOutputChunkAppendedEvent
  | CliOutputEventsAppendedEvent
  | StatusMessageRecordedEvent;

type AttemptEvent = Exclude<WindowEvent, StatusMessageRecordedEvent>;

/**
 * The tail of a child run's timeline, kept incrementally while the parent's
 * child rows refresh: its last few output events, plus the latest aggregate
 * and script record of every attempt those events belong to. Projected
 * through the history adapter, it is the child's output as its own view would
 * build it, cut down to what the parent's "Latest event" rows draw.
 *
 * Immutable: `add` returns a new state, so a cached state is never changed by
 * a read that a cache clear has since voided.
 */
export interface ChildRunLatestOutputState {
  /** Oldest first. */
  readonly window: readonly WindowEvent[];
  readonly aggregates: ReadonlyMap<string, CliOutputRecordedEvent>;
  readonly scripts: ReadonlyMap<string, ScriptExecutionRecordedEvent>;
}

export function emptyChildRunLatestOutputState(): ChildRunLatestOutputState {
  return { window: [], aggregates: new Map(), scripts: new Map() };
}

function attemptKeyOf(event: AttemptEvent | ScriptExecutionRecordedEvent) {
  return getCliEntryKey(
    event.target,
    event.runIndex ?? 0,
    event.attemptIndex,
    event.phase
  );
}

function windowKeyOf(event: WindowEvent): string | undefined {
  return event.eventType === TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED
    ? undefined
    : attemptKeyOf(event);
}

function tail(text: string): string {
  return text.length > WINDOW_TEXT_CHARS
    ? text.slice(-WINDOW_TEXT_CHARS)
    : text;
}

/**
 * An attempt's aggregate without what the window does not need: only its last
 * events (a finished attempt's aggregate carries every event it streamed) and
 * the tail of its script output.
 */
function trimAggregate(event: CliOutputRecordedEvent): CliOutputRecordedEvent {
  const output = event.payload.cliOutput;
  const events = output.structured?.events;
  return {
    ...event,
    payload: {
      cliOutput: {
        ...output,
        ...(output.structured && events && events.length > WINDOW_EVENTS
          ? {
              structured: {
                ...output.structured,
                events: events.slice(-WINDOW_EVENTS),
              },
            }
          : {}),
        ...(output.scriptOutput
          ? {
              scriptOutput: {
                ...output.scriptOutput,
                stdout: tail(output.scriptOutput.stdout),
                stderr: tail(output.scriptOutput.stderr),
              },
            }
          : {}),
      },
    },
  };
}

function trimScript(
  event: ScriptExecutionRecordedEvent
): ScriptExecutionRecordedEvent {
  return {
    ...event,
    payload: {
      ...event.payload,
      stdout: tail(event.payload.stdout ?? ""),
      stderr: tail(event.payload.stderr ?? ""),
    },
  };
}

/** Drop the oldest window events past the budget, keeping at least one. */
function trimWindow(window: WindowEvent[]): WindowEvent[] {
  let events = 0;
  let chars = 0;
  let start = window.length;
  while (start > 0) {
    const event = window[start - 1];
    const nextEvents =
      events +
      (event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED
        ? event.payload.events.length
        : event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
          ? 0
          : 1);
    const nextChars =
      chars +
      (event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
        ? event.payload.chunk.length
        : 0);
    if (
      start < window.length &&
      (nextEvents > WINDOW_EVENTS || nextChars > WINDOW_TEXT_CHARS)
    )
      break;
    events = nextEvents;
    chars = nextChars;
    start--;
  }
  return start === 0 ? window : window.slice(start);
}

/** Fold parsed timeline events, in file order, into the state. */
export function addChildRunLatestOutputEvents(
  state: ChildRunLatestOutputState,
  events: readonly WorkflowTimelineEvent[]
): ChildRunLatestOutputState {
  if (events.length === 0) return state;
  let window = [...state.window];
  const aggregates = new Map(state.aggregates);
  const scripts = new Map(state.scripts);
  for (const event of events) {
    switch (event.eventType) {
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED: {
        const trimmed = trimAggregate(event);
        aggregates.set(attemptKeyOf(event), trimmed);
        // An attempt with no streamed output (a prompt that failed before it
        // started, a silent script) is still the latest thing that happened.
        window.push(trimmed);
        break;
      }
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED:
      case TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED:
      case TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED:
        window.push(event);
        break;
      case TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED:
        scripts.set(attemptKeyOf(event), trimScript(event));
        break;
    }
  }
  window = trimWindow(window);
  const referenced = new Set(
    window.flatMap((event) => windowKeyOf(event) ?? [])
  );
  for (const map of [aggregates, scripts])
    for (const key of map.keys()) if (!referenced.has(key)) map.delete(key);
  return { window, aggregates, scripts };
}

/**
 * The state projected the way the child's own view projects its whole
 * timeline, or `undefined` when the child has produced no output yet.
 */
export function projectChildRunLatestOutput(
  state: ChildRunLatestOutputState,
  manifest: WorkflowRunManifest,
  adapter: Pick<OutputHistoryTimelineAdapter, "project">
): ChildRunLatestOutput | undefined {
  if (state.window.length === 0) return undefined;
  // Each attempt's aggregate once (its latest), however many times the
  // window saw it recorded.
  const events: WorkflowTimelineEvent[] = [
    ...state.window.filter(
      (event) => event.eventType !== TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED
    ),
    ...state.aggregates.values(),
    ...state.scripts.values(),
  ];
  const history = adapter.project(manifest, events);
  return {
    orderedEntries: history.orderedEntries,
    activityEntries: history.activityEntries ?? [],
  };
}
