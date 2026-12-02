/**
 * Resolving the stubbed bodies of CLI outputs and workspace snapshots for
 * consumers that need whole content (copy, undo, diff previews;
 * dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Consumers that assume the whole
 * run is loaded").
 *
 * The pure half collects the page ids a value's stubs point at and fills a
 * value from pages already in hand. `withLoadedBodies` ties them to the
 * on-demand loader. An unpaged run (no stubs) is returned as it is, by
 * identity, without touching the loader or the store.
 */
import type { CliOutput } from "@/types/cliEvents";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { WorkspaceSnapshot } from "@root/types/OutputHistoryTypes";
import {
  fillEventFromPages,
  fillSnapshotFromPages,
  type RunViewPages,
} from "@root/utils/RunViewPagedHistory";
import { loadRunViewPages } from "./runViewPageLoader";

/** Page ids of the stubbed bodies among `events`, in first-seen order. */
export function collectEventPageIds(
  events: Iterable<CliEvent> | undefined,
  into: Set<string> = new Set()
): Set<string> {
  if (events) {
    for (const event of events) {
      if (event.body) into.add(event.body.pageId);
    }
  }
  return into;
}

/** Page ids of the stubbed `structuredPatch` bodies of a snapshot's files. */
export function collectSnapshotPageIds(
  snapshot: WorkspaceSnapshot | undefined,
  into: Set<string> = new Set()
): Set<string> {
  for (const change of snapshot?.changedFiles ?? []) {
    if (change.structuredPatchBody) {
      into.add(change.structuredPatchBody.pageId);
    }
  }
  return into;
}

/** Page ids of every stub in the outputs' events and the snapshots' patches. */
export function collectBodyPageIds(
  outputs: Iterable<CliOutput | undefined>,
  snapshots: Iterable<WorkspaceSnapshot | undefined> = []
): string[] {
  const ids = new Set<string>();
  for (const output of outputs) {
    collectEventPageIds(output?.structured?.events, ids);
  }
  for (const snapshot of snapshots) collectSnapshotPageIds(snapshot, ids);
  return [...ids];
}

/** The output with every stub whose page is in `pages` filled; same object when none. */
export function fillOutputFromPages(
  output: CliOutput,
  pages: RunViewPages
): CliOutput {
  const structured = output.structured;
  const events = structured?.events;
  if (!structured || !events?.some((event) => event.body)) return output;
  return {
    ...output,
    structured: {
      ...structured,
      events: events.map((event) => fillEventFromPages(event, pages)),
    },
  };
}

/** The snapshot with every stubbed patch filled; same object when it has none. */
export function fillSnapshotPatches(
  snapshot: WorkspaceSnapshot | undefined,
  pages: RunViewPages
): WorkspaceSnapshot | undefined {
  return snapshot && collectSnapshotPageIds(snapshot).size > 0
    ? fillSnapshotFromPages(snapshot, pages)
    : snapshot;
}

/** The event filled from `pages`; same object when it is not a stub. */
export function fillEventBody(event: CliEvent, pages: RunViewPages): CliEvent {
  return event.body ? fillEventFromPages(event, pages) : event;
}

export interface LoadedBodies {
  /** Page ids the loader had to fetch or confirm; empty for an unpaged value. */
  pageIds: string[];
  /** The loaded pages, held here so eviction cannot take them mid-read. */
  pages: RunViewPages;
}

/**
 * Loads every page the outputs and snapshots are stubbed against. Resolves with
 * no pages at all (and never calls the loader) when nothing is stubbed.
 * Rejects as `loadRunViewPages` does.
 */
export async function loadBodiesFor(
  outputs: Iterable<CliOutput | undefined>,
  snapshots: Iterable<WorkspaceSnapshot | undefined> = []
): Promise<LoadedBodies> {
  const pageIds = collectBodyPageIds(outputs, snapshots);
  if (pageIds.length === 0) return { pageIds, pages: {} };
  return { pageIds, pages: await loadRunViewPages(pageIds) };
}

/** Whether any stub in the outputs or snapshots still needs a page. */
export function hasStubbedBodies(
  outputs: Iterable<CliOutput | undefined>,
  snapshots: Iterable<WorkspaceSnapshot | undefined> = []
): boolean {
  return collectBodyPageIds(outputs, snapshots).length > 0;
}
