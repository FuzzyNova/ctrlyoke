/**
 * Body store for a paged run view (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
 * "Design: paged run view").
 *
 * When `RUN_VIEW_LOADED` carries `pagedHistory: true`, the history held by
 * `workflowStore` contains stubs (`CliEvent.body` refs) and the bodies live
 * here, keyed `pageId -> bodyId -> body`. The store is deliberately separate
 * from `workflowStore`: a page arriving must not re-project the run, so the
 * rendering step depends on `bodiesVersion` / `lastArrival` here and rebuilds
 * only the rows whose stubs point into the arrived pages.
 *
 * Ownership: only the `RUN_VIEW_LOADED` and `RUN_VIEW_PAGES_LOADED` handlers
 * (and the fetching hook) write. For an unpaged history, or no history, the
 * store is empty (`paged === false`) and everything here is a no-op.
 */
import { create } from "zustand";
import type { RunViewBodyRef } from "@root/types/CliOutputTypes";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type {
  RunViewPages,
  RunViewPageTableEntry,
} from "@root/utils/RunViewPagedHistory";
import type { RunViewEventBody } from "@root/utils/RunViewStub";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";

/** What the last `RUN_VIEW_PAGES_LOADED` (or seed) added: one record per update. */
export interface RunViewPagesArrival {
  /** `bodiesVersion` after the update. */
  version: number;
  /** Ids of the pages that landed in that update. */
  pageIds: string[];
}

interface RunViewPagesState {
  /** Address whose paged history the store describes; null when not paged. */
  address: WorkflowViewAddress | null;
  paged: boolean;
  /** Watermark of the `RUN_VIEW_LOADED` the page table belongs to. */
  nextSequence: number;
  /** Page table in the order the host sent it. */
  pageTable: RunViewPageTableEntry[];
  /** `pageTable` by id, for O(1) size and membership lookups. */
  pageTableById: Record<string, RunViewPageTableEntry>;
  /** pageId -> bodyId -> body, for the pages currently resident. */
  pages: RunViewPages;
  /** Sum of the page-table sizes of the resident pages. */
  residentBytes: number;
  /** In-flight request id -> the page ids it asked for. */
  pendingRequests: Record<string, string[]>;
  /**
   * Increases on every update that adds or removes bodies. Depend on this (not
   * on `pages`) to learn that something changed; read `lastArrival` for what.
   */
  bodiesVersion: number;
  lastArrival: RunViewPagesArrival | null;
}

export interface RunViewPagesSnapshotInput {
  address: WorkflowViewAddress;
  pagedHistory: boolean | undefined;
  nextSequence: number | undefined;
  pageTable: RunViewPageTableEntry[] | undefined;
  initialPages: RunViewPages | undefined;
}

export interface RunViewPagesArrivalInput {
  requestId: string;
  address: WorkflowViewAddress;
  nextSequence: number;
  pages: RunViewPages;
}

interface RunViewPagesActions {
  /**
   * Apply the paging fields of a `RUN_VIEW_LOADED`. Unpaged (or absent) paging
   * clears the store. A paged snapshot for another address starts empty; for
   * the same address it keeps the resident pages whose ids are in the new
   * table (and the pending requests for such ids) and drops the rest. Pages in
   * `initialPages` are then added. Returns the ids of pages seeded.
   */
  applyRunView: (input: RunViewPagesSnapshotInput) => string[];
  /**
   * Apply a `RUN_VIEW_PAGES_LOADED` in one store update. Ignored (returns
   * false) unless the address and `nextSequence` match the current paged
   * state. Pages whose id is not in the page table are dropped. The request is
   * retired either way it matched.
   */
  receivePages: (input: RunViewPagesArrivalInput) => boolean;
  /** Record `pageIds` as requested under `requestId` (replaces that id's set). */
  markRequested: (pageIds: string[], requestId: string) => void;
  /** Retire a request without pages (timeout, cancel). */
  settleRequest: (requestId: string) => void;
  /** Drop resident pages and adjust `residentBytes`; unknown ids are ignored. */
  evictPages: (pageIds: string[]) => void;
  /** Back to the empty, unpaged state. */
  clear: () => void;
}

export type RunViewPagesStore = RunViewPagesState & RunViewPagesActions;

const EMPTY_STATE: RunViewPagesState = {
  address: null,
  paged: false,
  nextSequence: 0,
  pageTable: [],
  pageTableById: {},
  pages: {},
  residentBytes: 0,
  pendingRequests: {},
  bodiesVersion: 0,
  lastArrival: null,
};

function indexTable(
  table: readonly RunViewPageTableEntry[]
): Record<string, RunViewPageTableEntry> {
  const byId: Record<string, RunViewPageTableEntry> = {};
  for (const entry of table) byId[entry.id] = entry;
  return byId;
}

function residentBytesOf(
  pages: RunViewPages,
  byId: Record<string, RunViewPageTableEntry>
): number {
  let bytes = 0;
  for (const id of Object.keys(pages)) bytes += byId[id]?.bytes ?? 0;
  return bytes;
}

/** `incoming` restricted to ids the table knows. */
function knownPages(
  incoming: RunViewPages | undefined,
  byId: Record<string, RunViewPageTableEntry>
): RunViewPages {
  const kept: RunViewPages = {};
  for (const [id, page] of Object.entries(incoming ?? {})) {
    if (byId[id]) kept[id] = page;
  }
  return kept;
}

export const useRunViewPagesStore = create<RunViewPagesStore>()((set, get) => ({
  ...EMPTY_STATE,

  applyRunView: (input) => {
    const state = get();
    if (!input.pagedHistory || !input.pageTable) {
      if (state.paged || state.address !== null) {
        set({ ...EMPTY_STATE, bodiesVersion: state.bodiesVersion + 1 });
      }
      return [];
    }
    const byId = indexTable(input.pageTable);
    const sameAddress =
      state.paged && areWorkflowAddressesEqual(state.address, input.address);
    const kept: RunViewPages = {};
    const pendingRequests: Record<string, string[]> = {};
    if (sameAddress) {
      for (const [id, page] of Object.entries(state.pages)) {
        if (byId[id]) kept[id] = page;
      }
      for (const [requestId, ids] of Object.entries(state.pendingRequests)) {
        const remaining = ids.filter((id) => byId[id] && !kept[id]);
        if (remaining.length > 0) pendingRequests[requestId] = remaining;
      }
    }
    const seeded = knownPages(input.initialPages, byId);
    const pages = { ...kept, ...seeded };
    const seededIds = Object.keys(seeded);
    const droppedAny =
      sameAddress &&
      Object.keys(state.pages).length !== Object.keys(kept).length;
    set({
      address: input.address,
      paged: true,
      nextSequence: input.nextSequence ?? 0,
      pageTable: input.pageTable,
      pageTableById: byId,
      pages,
      residentBytes: residentBytesOf(pages, byId),
      pendingRequests,
      bodiesVersion: state.bodiesVersion + 1,
      lastArrival:
        seededIds.length > 0 || droppedAny
          ? { version: state.bodiesVersion + 1, pageIds: seededIds }
          : null,
    });
    return seededIds;
  },

  receivePages: (input) => {
    const state = get();
    if (
      !state.paged ||
      state.nextSequence !== input.nextSequence ||
      !areWorkflowAddressesEqual(state.address, input.address)
    ) {
      return false;
    }
    const added = knownPages(input.pages, state.pageTableById);
    const addedIds = Object.keys(added);
    const { [input.requestId]: _settled, ...pendingRequests } =
      state.pendingRequests;
    if (addedIds.length === 0) {
      set({ pendingRequests });
      return true;
    }
    const pages = { ...state.pages, ...added };
    const version = state.bodiesVersion + 1;
    set({
      pages,
      residentBytes: residentBytesOf(pages, state.pageTableById),
      pendingRequests,
      bodiesVersion: version,
      lastArrival: { version, pageIds: addedIds },
    });
    return true;
  },

  markRequested: (pageIds, requestId) => {
    set((state) => ({
      pendingRequests: { ...state.pendingRequests, [requestId]: [...pageIds] },
    }));
  },

  settleRequest: (requestId) => {
    const state = get();
    if (!(requestId in state.pendingRequests)) return;
    const { [requestId]: _settled, ...pendingRequests } = state.pendingRequests;
    set({ pendingRequests });
  },

  evictPages: (pageIds) => {
    const state = get();
    const evicted = pageIds.filter((id) => id in state.pages);
    if (evicted.length === 0) return;
    const pages = { ...state.pages };
    for (const id of evicted) delete pages[id];
    set({
      pages,
      residentBytes: residentBytesOf(pages, state.pageTableById),
      bodiesVersion: state.bodiesVersion + 1,
      lastArrival: null,
    });
  },

  clear: () => {
    const state = get();
    if (!state.paged && state.address === null) return;
    set({ ...EMPTY_STATE, bodiesVersion: state.bodiesVersion + 1 });
  },
}));

/** The body a stub's `body` ref points at, or undefined while its page is absent. */
export function getLoadedEventBody(
  ref: RunViewBodyRef | undefined
): RunViewEventBody | undefined {
  if (!ref) return undefined;
  return useRunViewPagesStore.getState().pages[ref.pageId]?.[ref.bodyId];
}

/** Whether the page is resident. */
export function isRunViewPageLoaded(pageId: string): boolean {
  return pageId in useRunViewPagesStore.getState().pages;
}

/** Page ids with a request in flight (deduplicated). */
export function getPendingRunViewPageIds(): string[] {
  const ids = new Set<string>();
  for (const requested of Object.values(
    useRunViewPagesStore.getState().pendingRequests
  )) {
    for (const id of requested) ids.add(id);
  }
  return [...ids];
}
