/**
 * The webview's one `RunViewPageFetcher` and the on-demand loading API built on
 * it (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Consumers that assume the
 * whole run is loaded").
 *
 * The fetcher is module-level, not owned by a component: copy, undo and export
 * need bodies whether or not an `OutputSection` is mounted, and the scroll
 * hook (`useRunViewPageFetcher`) and these callers must share a single request
 * channel so the one-request-in-flight rule, demand-over-prefetch priority and
 * the timeout/retry apply to both. It is created on first use and lives for the
 * page; it follows the body store, so a new run view or an address change
 * rejects the loads still waiting.
 *
 * Eviction: pages that land count toward the resident budget and may be
 * evicted by `useRunViewPageEviction` as soon as they are not near the
 * viewport. A consumer therefore never reads the store after awaiting; the
 * promise resolves with the pages themselves (`loadRunViewPages`), which the
 * consumer keeps for as long as it needs them.
 */
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import type { RunViewPages } from "@root/utils/RunViewPagedHistory";
import { USER_FEEDBACK_SEVERITY } from "@root/types/DashboardConstants";
import { notifyUser } from "@utils/notifyUser";
import { RunViewPageFetcher } from "./runViewPageFetcher";

const BODIES_FAILURE_MESSAGE =
  "Couldn't load the full output — check the connection and try again.";

let sharedFetcher: RunViewPageFetcher | null = null;

/** The fetcher shared by the scroll hook and on-demand loads. */
export function getSharedRunViewPageFetcher(): RunViewPageFetcher {
  sharedFetcher ??= new RunViewPageFetcher((message) =>
    getVsCodeApi().postMessage(message)
  );
  return sharedFetcher;
}

/** Test seam: drops the shared fetcher so the next use builds a fresh one. */
export function resetSharedRunViewPageFetcherForTests(): void {
  sharedFetcher?.dispose();
  sharedFetcher = null;
}

/**
 * Loads the named pages (immediately when already resident) and resolves with
 * them, keyed by page id. Rejects with `RunViewPageLoadError` on give-up or
 * when the run view is replaced first.
 */
export function loadRunViewPages(
  pageIds: readonly string[]
): Promise<RunViewPages> {
  return getSharedRunViewPageFetcher().demand(pageIds);
}

/** `loadRunViewPages` for callers that only need the pages resident afterwards. */
export async function ensureRunViewPages(
  pageIds: readonly string[]
): Promise<void> {
  await loadRunViewPages(pageIds);
}

/** Shared failure feedback for every surface that loads bodies on demand. */
export function reportRunViewBodiesFailure(): void {
  notifyUser(BODIES_FAILURE_MESSAGE, USER_FEEDBACK_SEVERITY.ERROR);
}
