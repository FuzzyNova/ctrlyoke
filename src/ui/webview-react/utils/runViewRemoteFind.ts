/**
 * Client side of `FIND_IN_RUN_VIEW` for a paged run view
 * (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Find"): one request per
 * query/options change, answered with candidate bodies the client confirms by
 * loading their pages. Only the latest request's result is kept, and a result
 * belongs to the page table it was requested against: a new `RUN_VIEW_LOADED`
 * replaces that table, which discards it.
 */
import { create } from "zustand";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type {
  FindInRunViewMessage,
  FindInRunViewResultMessage,
} from "@root/types/WebviewMessageTypes";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";

export const RUN_VIEW_FIND_DEBOUNCE_MS = 200;

export interface RunViewFindResult {
  query: string;
  caseSensitive: boolean;
  /** Page table the request was made against. */
  tableRef: unknown;
  /** bodyId -> candidate. */
  candidates: ReadonlyMap<string, { pageId: string; count: number }>;
  truncated: boolean;
}

interface PendingRequest {
  requestId: string;
  query: string;
  caseSensitive: boolean;
  tableRef: unknown;
}

interface RunViewFindStore {
  result: RunViewFindResult | null;
}

export const useRunViewFindStore = create<RunViewFindStore>()(() => ({
  result: null,
}));

let latest: PendingRequest | null = null;
let counter = 0;
const idBase = Date.now().toString(36);

/** Drop the result and forget the in-flight request (late replies are ignored). */
export function clearRunViewFind(): void {
  latest = null;
  if (useRunViewFindStore.getState().result !== null) {
    useRunViewFindStore.setState({ result: null });
  }
}

/** Posts a `FIND_IN_RUN_VIEW` for the current paged run; no-op when not paged. */
export function requestRunViewFind(
  query: string,
  caseSensitive: boolean
): void {
  const state = useRunViewPagesStore.getState();
  if (!state.paged || !state.address || !query) {
    clearRunViewFind();
    return;
  }
  const requestId = `find-${idBase}-${++counter}`;
  latest = { requestId, query, caseSensitive, tableRef: state.pageTable };
  const message: FindInRunViewMessage = {
    type: MESSAGE_TYPES.FIND_IN_RUN_VIEW,
    address: state.address,
    requestId,
    nextSequence: state.nextSequence,
    query,
    caseSensitive,
  };
  getVsCodeApi().postMessage(message);
}

/** Inbound `FIND_IN_RUN_VIEW_RESULT`. Returns whether it was applied. */
export function receiveRunViewFindResult(
  message: FindInRunViewResultMessage
): boolean {
  const state = useRunViewPagesStore.getState();
  if (
    !latest ||
    latest.requestId !== message.requestId ||
    !state.paged ||
    state.pageTable !== latest.tableRef ||
    state.nextSequence !== message.nextSequence ||
    !areWorkflowAddressesEqual(state.address, message.address)
  ) {
    return false;
  }
  const candidates = new Map<string, { pageId: string; count: number }>();
  for (const c of message.candidates) {
    candidates.set(c.bodyId, { pageId: c.pageId, count: c.count });
  }
  useRunViewFindStore.setState({
    result: {
      query: latest.query,
      caseSensitive: latest.caseSensitive,
      tableRef: latest.tableRef,
      candidates,
      truncated: message.truncated,
    },
  });
  return true;
}
