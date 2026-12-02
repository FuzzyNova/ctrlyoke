/**
 * Paged form of a run history (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
 * "Design: paged run view"). `buildPagedRunHistory` replaces the heavy bodies of
 * a history with stubs and cuts the bodies into pages; `fillPagedRunHistory` is
 * its inverse. Pure and webview-safe; the input is shared and never mutated.
 */
import type { CliEvent, RunViewBodyRef } from "../types/CliOutputTypes";
import {
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
} from "../types/DashboardConstants";
import type {
  OrderedHistoryEntry,
  OutputActivityEntry,
  SnapshotFileChange,
  StepOutput,
  WorkflowOutputHistory,
  WorkspaceSnapshot,
} from "../types/OutputHistoryTypes";
import {
  activityIdentityKey,
  cliEntryIdentityKey,
  getCliEntryIdentity,
  normalizeStructuredActivityEvents,
} from "./OutputAttemptIdentity";
import { isPagedStructuredEventType } from "./RunViewPaging";
import {
  extractPagedEventBody,
  fillPagedEventBody,
  stubPagedEvent,
  type RunViewEventBody,
} from "./RunViewStub";

/** The two kinds of page: event bodies in row order, then snapshot patches. */
export const RUN_VIEW_PAGE_KINDS = {
  EVENTS: "events",
  SNAPSHOTS: "snapshots",
} as const;
export type RunViewPageKind =
  (typeof RUN_VIEW_PAGE_KINDS)[keyof typeof RUN_VIEW_PAGE_KINDS];

const PAGE_ID_PREFIX: Record<RunViewPageKind, string> = {
  [RUN_VIEW_PAGE_KINDS.EVENTS]: "e",
  [RUN_VIEW_PAGE_KINDS.SNAPSHOTS]: "s",
};

export interface RunViewPageTableEntry {
  id: string;
  kind: RunViewPageKind;
  /** Run-order ordinals (0-based, within `kind`) of the first and last body. */
  firstOrdinal: number;
  lastOrdinal: number;
  bodyCount: number;
  /** Serialized size of the page as `RUN_VIEW_PAGES_LOADED` will carry it. */
  bytes: number;
}

/** pageId → bodyId → body. */
export type RunViewPages = Record<string, Record<string, RunViewEventBody>>;

export interface RunViewPagedStats {
  /** Serialized size of the input history; only measured on request. */
  fullBytes?: number;
  lightBytes: number;
  /** Stubbed events (activity and aggregate copies). */
  stubBytes: number;
  /** Activity and ordered entries apart from their stubs. */
  textAndOtherBytes: number;
  /** Step outputs (workspace snapshots without their patches). */
  stepOutputBytes: number;
  /** Everything else: run metadata, undo records. */
  metadataBytes: number;
  stubCount: number;
  /** Aggregate events sent as an index into the identity's activity events. */
  aggregateRefHits: number;
  /** Serialized bytes those events would have cost as literal stubs. */
  aggregateRefBytes: number;
  /** Aggregate events kept literal (no identical activity twin). */
  aggregateLiteralEvents: number;
  /** Structured activity slices omitted because normalization emptied them. */
  droppedEmptySlices: number;
  bodyCount: number;
  pageCount: number;
  /** Total serialized bytes of all pages. */
  bodyBytes: number;
  pageBytes: { min: number; p50: number; p90: number; max: number };
}

export interface PagedRunHistory {
  history: WorkflowOutputHistory;
  pageTable: RunViewPageTableEntry[];
  pages: RunViewPages;
  stats: RunViewPagedStats;
}

export interface BuildPagedRunHistoryOptions {
  pageBudgetBytes: number;
  /** The history's `nextSequence`; part of every page id. */
  nextSequence: number;
  /** Also serialize the input to report `stats.fullBytes`. */
  measureFull?: boolean;
}

const encoder = new TextEncoder();

function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

interface AggregateRefCounters {
  hits: number;
  hitBytes: number;
  literal: number;
}

/** One attempt identity's stubbed activity events, in render order. */
interface FlatActivityEvents {
  events: CliEvent[];
  /** Serialized stub → index of its first occurrence in `events`. */
  indexByJson: Map<string, number>;
}

interface BodyRecord {
  id: string;
  body: RunViewEventBody;
  bytes: number;
  /** Refs handed to stubs, patched with the page id once pages are cut. */
  refs: RunViewBodyRef[];
}

/** Collects bodies of one page kind in run order, sharing identical ones. */
class BodyCollector {
  readonly records: BodyRecord[] = [];
  private readonly byContent = new Map<string, BodyRecord>();

  constructor(private readonly kind: RunViewPageKind) {}

  /** `shareKey` scopes sharing: bodies are shared only within one key. */
  add(shareKey: string, body: RunViewEventBody): RunViewBodyRef {
    const json = JSON.stringify(body);
    const contentKey = `${shareKey}\u0000${json}`;
    let record = this.byContent.get(contentKey);
    if (!record) {
      record = {
        id: `${PAGE_ID_PREFIX[this.kind]}${this.records.length}`,
        body,
        bytes: utf8Length(json),
        refs: [],
      };
      this.records.push(record);
      this.byContent.set(contentKey, record);
    }
    const ref: RunViewBodyRef = {
      pageId: "",
      bodyId: record.id,
      bytes: record.bytes,
    };
    record.refs.push(ref);
    return ref;
  }
}

/** Serialized size of `{ "<id>": <body>, ... }` for bodies of the given sizes. */
function pageBytesOf(records: readonly BodyRecord[]): number {
  let bytes = 2 + Math.max(0, records.length - 1);
  for (const record of records) {
    bytes += utf8Length(JSON.stringify(record.id)) + 1 + record.bytes;
  }
  return bytes;
}

/** Greedy packing of consecutive bodies; an oversized body is a page alone. */
function cutPages(
  collector: BodyCollector,
  kind: RunViewPageKind,
  pageBudgetBytes: number,
  nextSequence: number,
  table: RunViewPageTableEntry[],
  pages: RunViewPages
): void {
  const flush = (group: BodyRecord[], firstOrdinal: number): void => {
    if (group.length === 0) return;
    const lastOrdinal = firstOrdinal + group.length - 1;
    const id = `${PAGE_ID_PREFIX[kind]}${firstOrdinal}-${lastOrdinal}@${nextSequence}`;
    const page: Record<string, RunViewEventBody> = {};
    for (const record of group) {
      page[record.id] = record.body;
      for (const ref of record.refs) ref.pageId = id;
    }
    pages[id] = page;
    table.push({
      id,
      kind,
      firstOrdinal,
      lastOrdinal,
      bodyCount: group.length,
      bytes: pageBytesOf(group),
    });
  };

  let group: BodyRecord[] = [];
  let groupBytes = 2;
  let firstOrdinal = 0;
  collector.records.forEach((record, ordinal) => {
    const entryBytes = utf8Length(JSON.stringify(record.id)) + 1 + record.bytes;
    if (group.length > 0 && groupBytes + 1 + entryBytes > pageBudgetBytes) {
      flush(group, firstOrdinal);
      group = [];
      groupBytes = 2;
    }
    if (group.length === 0) firstOrdinal = ordinal;
    groupBytes += entryBytes + (group.length > 0 ? 1 : 0);
    group.push(record);
  });
  flush(group, firstOrdinal);
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))
  ];
}

function stubStructuredEvents(
  events: readonly CliEvent[],
  shareKey: string,
  collector: BodyCollector,
  onStub: (stub: CliEvent) => void
): CliEvent[] {
  return events.map((event) => {
    if (!isPagedStructuredEventType(event.type)) return event;
    const body = extractPagedEventBody(event);
    // No body to move: the event stays complete and needs no page.
    const ref = body
      ? collector.add(shareKey, body)
      : { pageId: "", bodyId: "", bytes: 0 };
    const stub = stubPagedEvent(event, ref);
    if (stub.body) onStub(stub);
    return stub;
  });
}

function stubSnapshot(
  snapshot: WorkspaceSnapshot | undefined,
  shareKey: string,
  collector: BodyCollector
): WorkspaceSnapshot | undefined {
  if (!snapshot) return snapshot;
  return {
    ...snapshot,
    changedFiles: snapshot.changedFiles.map((change) => {
      if (!change.structuredPatch) return change;
      const { structuredPatch, ...rest } = change;
      return {
        ...rest,
        structuredPatchBody: collector.add(`${shareKey}:${change.path}`, {
          structuredPatch,
        }),
      };
    }),
  };
}

function mapOutputs(
  outputs: { [index: number]: StepOutput } | undefined,
  group: string,
  collector: BodyCollector
): { [index: number]: StepOutput } | undefined {
  if (!outputs) return outputs;
  return Object.fromEntries(
    Object.entries(outputs).map(([index, output]) => [
      index,
      output.workspaceSnapshot
        ? {
            ...output,
            workspaceSnapshot: stubSnapshot(
              output.workspaceSnapshot,
              `${group}:${index}`,
              collector
            ),
          }
        : output,
    ])
  );
}

/**
 * The paged form of `history`.
 *
 * - Activity slices are normalized per attempt (in the projection's order:
 *   timestamp, then sequence) and every structured slice is marked
 *   `eventsNormalized`; slices whose events were all absorbed get `[]`.
 * - Every paged event of the activity slices and of the aggregate copies
 *   (`orderedEntries` CLI entries, not normalized) becomes a stub. Bodies of the
 *   two copies of one attempt are shared when they serialize identically.
 * - `structuredPatch` of snapshot `changedFiles` moves into bodies referenced by
 *   `structuredPatchBody`.
 * - Bodies are numbered in run order (activity slices, then aggregate-only
 *   bodies, then snapshots) and packed into pages up to `pageBudgetBytes`.
 */
export function buildPagedRunHistory(
  history: WorkflowOutputHistory,
  options: BuildPagedRunHistoryOptions
): PagedRunHistory {
  const events = new BodyCollector(RUN_VIEW_PAGE_KINDS.EVENTS);
  const snapshots = new BodyCollector(RUN_VIEW_PAGE_KINDS.SNAPSHOTS);
  const stubs: CliEvent[] = [];
  const onStub = (stub: CliEvent): void => {
    stubs.push(stub);
  };

  const flatByIdentity = new Map<string, FlatActivityEvents>();
  const counters: AggregateRefCounters = { hits: 0, hitBytes: 0, literal: 0 };
  let droppedEmptySlices = 0;

  // Activity slices, in the order the rows render.
  const source = history.activityEntries;
  let activityEntries = source;
  if (source) {
    const order = source
      .map((entry, index) => ({ entry, index }))
      .sort(
        (left, right) =>
          left.entry.timestampMs - right.entry.timestampMs ||
          left.entry.sequence - right.entry.sequence
      );
    const normalized = normalizeStructuredActivityEvents(
      order.map(({ entry }) => entry)
    );
    const next: Array<OutputActivityEntry | undefined> = new Array(
      source.length
    );
    for (const { entry, index } of order) {
      if (entry.kind !== OUTPUT_ACTIVITY_KINDS.STRUCTURED) {
        next[index] = entry;
        continue;
      }
      const identity = activityIdentityKey(entry);
      const stubbed = stubStructuredEvents(
        normalized.get(entry) ?? [],
        identity,
        events,
        onStub
      );
      // A slice normalization emptied projects nothing, so it is not sent.
      if (stubbed.length === 0) {
        droppedEmptySlices += 1;
        continue;
      }
      let flat = flatByIdentity.get(identity);
      if (!flat) {
        flat = { events: [], indexByJson: new Map() };
        flatByIdentity.set(identity, flat);
      }
      for (const stub of stubbed) {
        const json = JSON.stringify(stub);
        if (!flat.indexByJson.has(json)) {
          flat.indexByJson.set(json, flat.events.length);
        }
        flat.events.push(stub);
      }
      next[index] = { ...entry, events: stubbed, eventsNormalized: true };
    }
    activityEntries = next.filter(
      (entry): entry is OutputActivityEntry => entry !== undefined
    );
  }

  const orderedEntries: OrderedHistoryEntry[] = history.orderedEntries.map(
    (entry) => {
      if (entry.kind !== OUTPUT_HISTORY_KINDS.CLI) return entry;
      const structured = entry.cliOutput.structured;
      if (!structured?.events?.length) return entry;
      const identity = cliEntryIdentityKey(getCliEntryIdentity(entry));
      const aggregateStubs: CliEvent[] = [];
      const stubbed = stubStructuredEvents(
        structured.events,
        identity,
        events,
        (stub) => aggregateStubs.push(stub)
      );
      const flat = flatByIdentity.get(identity);
      const refs: Array<number | CliEvent> = [];
      let hits = 0;
      let hitBytes = 0;
      for (const event of stubbed) {
        const json = JSON.stringify(event);
        const index = flat?.indexByJson.get(json);
        if (index !== undefined) {
          refs.push(index);
          hits += 1;
          hitBytes += utf8Length(json);
        } else {
          refs.push(event);
        }
      }
      if (hits === 0) {
        // Nothing to reference: keep the plain form.
        for (const stub of aggregateStubs) onStub(stub);
        counters.literal += stubbed.length;
        return {
          ...entry,
          cliOutput: {
            ...entry.cliOutput,
            structured: { ...structured, events: stubbed },
          },
        };
      }
      counters.hits += hits;
      counters.hitBytes += hitBytes;
      counters.literal += stubbed.length - hits;
      const literalRefs = new Set(refs);
      for (const stub of aggregateStubs) {
        if (literalRefs.has(stub)) onStub(stub);
      }
      return {
        ...entry,
        cliOutput: {
          ...entry.cliOutput,
          structured: { ...structured, events: [], pagedEventRefs: refs },
        },
      };
    }
  );

  const promptOutputs = mapOutputs(
    history.promptOutputs,
    "prompt",
    snapshots
  ) as WorkflowOutputHistory["promptOutputs"];
  const finalStepOutputs = mapOutputs(
    history.finalStepOutputs,
    "final",
    snapshots
  );

  const pagedHistory: WorkflowOutputHistory = {
    ...history,
    promptOutputs,
    ...(finalStepOutputs ? { finalStepOutputs } : {}),
    orderedEntries,
    ...(activityEntries ? { activityEntries } : {}),
  };

  const pageTable: RunViewPageTableEntry[] = [];
  const pages: RunViewPages = {};
  for (const [collector, kind] of [
    [events, RUN_VIEW_PAGE_KINDS.EVENTS],
    [snapshots, RUN_VIEW_PAGE_KINDS.SNAPSHOTS],
  ] as const) {
    cutPages(
      collector,
      kind,
      options.pageBudgetBytes,
      options.nextSequence,
      pageTable,
      pages
    );
  }

  return {
    history: pagedHistory,
    pageTable,
    pages,
    stats: measureStats(
      history,
      pagedHistory,
      stubs,
      pageTable,
      options,
      counters,
      droppedEmptySlices
    ),
  };
}

function measureStats(
  full: WorkflowOutputHistory,
  paged: WorkflowOutputHistory,
  stubs: readonly CliEvent[],
  pageTable: readonly RunViewPageTableEntry[],
  options: BuildPagedRunHistoryOptions,
  counters: AggregateRefCounters,
  droppedEmptySlices: number
): RunViewPagedStats {
  const lightBytes = utf8Length(JSON.stringify(paged));
  let stubBytes = 0;
  for (const stub of stubs) stubBytes += utf8Length(JSON.stringify(stub));
  const stepOutputBytes =
    utf8Length(JSON.stringify(paged.promptOutputs ?? {})) +
    utf8Length(JSON.stringify(paged.finalStepOutputs ?? {}));
  const entriesBytes =
    utf8Length(JSON.stringify(paged.orderedEntries)) +
    utf8Length(JSON.stringify(paged.activityEntries ?? []));
  const sizes = pageTable.map((page) => page.bytes).sort((a, b) => a - b);
  return {
    ...(options.measureFull
      ? { fullBytes: utf8Length(JSON.stringify(full)) }
      : {}),
    lightBytes,
    stubBytes,
    textAndOtherBytes: Math.max(0, entriesBytes - stubBytes),
    stepOutputBytes,
    metadataBytes: Math.max(0, lightBytes - entriesBytes - stepOutputBytes),
    stubCount: stubs.length,
    aggregateRefHits: counters.hits,
    aggregateRefBytes: counters.hitBytes,
    aggregateLiteralEvents: counters.literal,
    droppedEmptySlices,
    bodyCount: pageTable.reduce((sum, page) => sum + page.bodyCount, 0),
    pageCount: pageTable.length,
    bodyBytes: sizes.reduce((sum, bytes) => sum + bytes, 0),
    pageBytes: {
      min: sizes[0] ?? 0,
      p50: percentile(sizes, 0.5),
      p90: percentile(sizes, 0.9),
      max: sizes[sizes.length - 1] ?? 0,
    },
  };
}

function findBody(
  pages: RunViewPages,
  ref: RunViewBodyRef
): RunViewEventBody | undefined {
  return pages[ref.pageId]?.[ref.bodyId];
}

export function fillEventFromPages(
  event: CliEvent,
  pages: RunViewPages
): CliEvent {
  if (!event.body) return event;
  const body = findBody(pages, event.body);
  return body ? fillPagedEventBody(event, body) : event;
}

export function fillSnapshotFromPages(
  snapshot: WorkspaceSnapshot | undefined,
  pages: RunViewPages
): WorkspaceSnapshot | undefined {
  if (!snapshot) return snapshot;
  return {
    ...snapshot,
    changedFiles: snapshot.changedFiles.map((change: SnapshotFileChange) => {
      if (!change.structuredPatchBody) return change;
      const body = findBody(pages, change.structuredPatchBody);
      if (!body) return change;
      const { structuredPatchBody: _ref, ...rest } = change;
      return {
        ...rest,
        structuredPatch:
          body.structuredPatch as SnapshotFileChange["structuredPatch"],
      };
    }),
  };
}

function fillOutputs(
  outputs: { [index: number]: StepOutput } | undefined,
  pages: RunViewPages
): { [index: number]: StepOutput } | undefined {
  if (!outputs) return outputs;
  return Object.fromEntries(
    Object.entries(outputs).map(([index, output]) => [
      index,
      output.workspaceSnapshot
        ? {
            ...output,
            workspaceSnapshot: fillSnapshotFromPages(
              output.workspaceSnapshot,
              pages
            ),
          }
        : output,
    ])
  );
}

/**
 * Inverse of `buildPagedRunHistory`: writes every body found in `pages` back.
 * A stub whose page is absent stays a stub.
 *
 * With all pages present the result deep-equals the input history except for
 * the normalization the builder applied: each structured activity slice carries
 * its attempt-normalized events (tool calls merged with their results, streamed
 * bash updates merged) and `eventsNormalized: true`; slices fully absorbed by
 * that normalization are absent. Aggregate copies, snapshots and everything else are
 * equal to the input.
 */
export function fillPagedRunHistory(
  paged: Pick<PagedRunHistory, "history">,
  pages: RunViewPages
): WorkflowOutputHistory {
  const history = expandPagedAggregateEvents(paged.history);
  const promptOutputs = fillOutputs(
    history.promptOutputs,
    pages
  ) as WorkflowOutputHistory["promptOutputs"];
  const finalStepOutputs = fillOutputs(history.finalStepOutputs, pages);
  return {
    ...history,
    promptOutputs,
    ...(finalStepOutputs ? { finalStepOutputs } : {}),
    orderedEntries: history.orderedEntries.map((entry) => {
      if (entry.kind !== OUTPUT_HISTORY_KINDS.CLI) return entry;
      const structured = entry.cliOutput.structured;
      if (!structured?.events?.length) return entry;
      return {
        ...entry,
        cliOutput: {
          ...entry.cliOutput,
          structured: {
            ...structured,
            events: structured.events.map((event) =>
              fillEventFromPages(event, pages)
            ),
          },
        },
      };
    }),
    ...(history.activityEntries
      ? {
          activityEntries: history.activityEntries.map((activity) =>
            activity.events
              ? {
                  ...activity,
                  events: activity.events.map((event) =>
                    fillEventFromPages(event, pages)
                  ),
                }
              : activity
          ),
        }
      : {}),
  };
}

/**
 * The flat, render-ordered list of an attempt identity's activity events: the
 * structured slices sorted by timestamp, then sequence, concatenated. The
 * numbers in `pagedEventRefs` index it.
 */
function flatActivityEventsByIdentity(
  activityEntries: readonly OutputActivityEntry[]
): Map<string, CliEvent[]> {
  const byIdentity = new Map<string, CliEvent[]>();
  const sorted = [...activityEntries].sort(
    (left, right) =>
      left.timestampMs - right.timestampMs || left.sequence - right.sequence
  );
  for (const entry of sorted) {
    if (entry.kind !== OUTPUT_ACTIVITY_KINDS.STRUCTURED || !entry.events) {
      continue;
    }
    const key = activityIdentityKey(entry);
    const list = byIdentity.get(key);
    if (list) list.push(...entry.events);
    else byIdentity.set(key, [...entry.events]);
  }
  return byIdentity;
}

/**
 * Receiving side of the aggregate-by-reference encoding: restores each CLI
 * aggregate's `structured.events` from `pagedEventRefs`, pointing at the very
 * stub objects of the activity events (no clones), and drops `pagedEventRefs`.
 * Copy-on-write: entries without refs, and a history without any, are returned
 * as they are, and the input is never mutated. Never serialized: expand only
 * after the history has been received.
 */
export function expandPagedAggregateEvents(
  history: WorkflowOutputHistory
): WorkflowOutputHistory {
  const hasRefs = history.orderedEntries.some(
    (entry) =>
      entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
      entry.cliOutput.structured?.pagedEventRefs
  );
  if (!hasRefs) return history;
  const flat = flatActivityEventsByIdentity(history.activityEntries ?? []);
  return {
    ...history,
    orderedEntries: history.orderedEntries.map((entry) => {
      if (entry.kind !== OUTPUT_HISTORY_KINDS.CLI) return entry;
      const structured = entry.cliOutput.structured;
      const refs = structured?.pagedEventRefs;
      if (!structured || !refs) return entry;
      const list = flat.get(cliEntryIdentityKey(getCliEntryIdentity(entry)));
      const { pagedEventRefs: _refs, ...rest } = structured;
      return {
        ...entry,
        cliOutput: {
          ...entry.cliOutput,
          structured: {
            ...rest,
            events: refs.flatMap((ref) => {
              if (typeof ref !== "number") return [ref];
              const event = list?.[ref];
              return event ? [event] : [];
            }),
          },
        },
      };
    }),
  };
}
