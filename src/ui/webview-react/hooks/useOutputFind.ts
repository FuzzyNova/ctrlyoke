import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import type { OptionalOutputAttempt } from "@root/types/OutputHistoryTypes";
import {
  isSameOutputAttempt,
  pickOutputAttempt,
} from "@root/utils/OutputAttemptIdentity";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { OutputMessageTarget } from "@utils/outputProjection";
import type { OutputRenderRow } from "@utils/outputRows";
import {
  findOutputMatches,
  mergeCandidateMatches,
  type OutputFindMatch,
  type RowFindDecoration,
} from "@utils/outputFind";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import {
  clearRunViewFind,
  requestRunViewFind,
  RUN_VIEW_FIND_DEBOUNCE_MS,
  useRunViewFindStore,
  type RunViewFindResult,
} from "@utils/runViewRemoteFind";
import {
  ensureRunViewPages,
  reportRunViewBodiesFailure,
} from "@utils/runViewPageLoader";

export interface OutputFindState {
  isOpen: boolean;
  query: string;
  matchCount: number;
  currentMatch: number;
  caseSensitive: boolean;
  /**
   * Paged runs only: some matches are unconfirmed candidates in bodies that
   * are not loaded (or the candidate list was cut), so the totals below are
   * estimates. `approximateTotal`/`approximatePosition` weigh each pending
   * candidate by its occurrence count; `matchCount`/`currentMatch` still index
   * the match list.
   */
  approximate: boolean;
  approximateTotal: number;
  approximatePosition: number;
  truncated: boolean;
}

const INITIAL_STATE: OutputFindState = {
  isOpen: false,
  query: "",
  matchCount: 0,
  currentMatch: 0,
  caseSensitive: false,
  approximate: false,
  approximateTotal: 0,
  approximatePosition: 0,
  truncated: false,
};

/** The remote candidates for this query, or null when none apply. */
function useRunViewRemoteFind(
  query: string,
  caseSensitive: boolean,
  enabled: boolean
): RunViewFindResult | null {
  const paged = useRunViewPagesStore((s) => s.paged);
  const table = useRunViewPagesStore((s) => s.pageTable);
  const result = useRunViewFindStore((s) => s.result);

  useEffect(() => {
    if (!enabled || !paged || !query) {
      clearRunViewFind();
      return;
    }
    const timer = setTimeout(
      () => requestRunViewFind(query, caseSensitive),
      RUN_VIEW_FIND_DEBOUNCE_MS
    );
    return () => clearTimeout(timer);
  }, [enabled, paged, query, caseSensitive, table]);

  return result &&
    paged &&
    result.tableRef === table &&
    result.query === query &&
    result.caseSensitive === caseSensitive
    ? result
    : null;
}

interface PendingConfirmation {
  rowKey: string;
  rowIndex: number;
  direction: 1 | -1;
  /** Set when an attempt preference, not the user, led to the candidate. */
  preferred?: PendingPreference;
}

function summarizeMatches(
  matches: readonly OutputFindMatch[],
  currentMatch: number,
  truncated: boolean
) {
  let total = 0;
  let before = 0;
  let anyPending = false;
  matches.forEach((match, index) => {
    const weight = match.pending ? match.pending.count : 1;
    anyPending ||= match.pending !== undefined;
    if (index < currentMatch - 1) before += weight;
    total += weight;
  });
  const approximate = anyPending || truncated;
  return {
    approximate,
    approximateTotal: approximate ? total : 0,
    approximatePosition: approximate && currentMatch > 0 ? before + 1 : 0,
    truncated,
  };
}

/** Where a search should land: a step, and the attempt within it if known. */
type OutputFindPreference = OptionalOutputAttempt & {
  preferredTarget?: OutputMessageTarget | null;
};

export type OutputFindOpenRequest = OutputFindPreference & { query: string };

/**
 * An attempt preference that paged candidates may still satisfy better than
 * the loaded match `shown`. It holds only for one query and page table.
 */
interface PendingPreference {
  preference: OutputFindPreference;
  query: string;
  caseSensitive: boolean;
  tableRef: unknown;
  shown: OutputFindMatch | undefined;
}

const PREFERENCE_RANK = { OTHER: 0, STEP: 1, ATTEMPT: 2 } as const;

function rankMatch(
  match: OutputFindMatch,
  preference: OutputFindPreference
): number {
  const { preferredTarget } = preference;
  if (
    !preferredTarget ||
    match.target?.kind !== preferredTarget.kind ||
    match.target.index !== preferredTarget.index
  ) {
    return PREFERENCE_RANK.OTHER;
  }
  return isSameOutputAttempt(match, preference)
    ? PREFERENCE_RANK.ATTEMPT
    : PREFERENCE_RANK.STEP;
}

/** The first match in the attempt, else in the step, else the first one. */
function getInitialMatchIndex(
  matches: readonly OutputFindMatch[],
  preference: OutputFindPreference
): number {
  let best = 0;
  matches.forEach((match, index) => {
    if (rankMatch(match, preference) > rankMatch(matches[best], preference)) {
      best = index;
    }
  });
  return best;
}

/**
 * Where to go after a false candidate that a preference led to: the next match
 * of the best rank left, wrapping, so an attempt is not left while it still has
 * one. -1 when no match is in the preferred step.
 */
function getNextPreferredIndex(
  matches: readonly OutputFindMatch[],
  preference: OutputFindPreference,
  rowIndex: number
): number {
  if (matches.length === 0) return -1;
  const rank = rankMatch(
    matches[getInitialMatchIndex(matches, preference)],
    preference
  );
  if (rank === PREFERENCE_RANK.OTHER) return -1;
  const next = matches.findIndex(
    (match) =>
      match.rowIndex > rowIndex && rankMatch(match, preference) === rank
  );
  return next >= 0 ? next : getInitialMatchIndex(matches, preference);
}

export function useOutputFind(
  rows: OutputRenderRow[],
  onRevealMatch: (match: OutputFindMatch) => void,
  externalRequest?: OutputFindOpenRequest | null
) {
  const [state, setState] = useState<OutputFindState>(INITIAL_STATE);
  const stateRef = useRef<OutputFindState>(INITIAL_STATE);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const remote = useRunViewRemoteFind(
    state.query,
    state.caseSensitive,
    state.isOpen
  );
  // Candidates whose page failed to load are skipped until a new result.
  const [skipped, setSkipped] = useState<{
    result: RunViewFindResult | null;
    ids: ReadonlySet<string>;
  }>({ result: null, ids: new Set() });
  const skippedIds = skipped.result === remote ? skipped.ids : undefined;
  const confirmRef = useRef<PendingConfirmation | null>(null);
  const preferenceRef = useRef<PendingPreference | null>(null);

  const buildMatches = useCallback(
    (query: string, caseSensitive: boolean) => {
      const local = findOutputMatches(rows, query, caseSensitive);
      return remote && remote.query === query
        ? mergeCandidateMatches(rows, local, remote.candidates, skippedIds)
        : local;
    },
    [remote, rows, skippedIds]
  );

  const matches = useMemo(
    () => buildMatches(state.query, state.caseSensitive),
    [buildMatches, state.query, state.caseSensitive]
  );
  const truncated = remote?.truncated ?? false;

  const revealMatch = useCallback(
    (
      match: OutputFindMatch | undefined,
      direction: 1 | -1 = 1,
      preferred?: PendingPreference
    ) => {
      // Going anywhere else abandons a candidate still loading, so its page
      // cannot pull the view back.
      confirmRef.current = null;
      if (!match) {
        return;
      }
      onRevealMatch(match);
      requestAnimationFrame(() => {
        onRevealMatch(match);
      });
      const pending = match.pending;
      if (!pending) {
        return;
      }
      // An unconfirmed candidate: the row exists as a stub, so the scroll
      // above lands now; load its page and let the effect below step onto the
      // real match (or past a false positive).
      const confirmation: PendingConfirmation = {
        rowKey: match.rowKey,
        rowIndex: match.rowIndex,
        direction,
        preferred,
      };
      confirmRef.current = confirmation;
      ensureRunViewPages([pending.pageId]).catch(() => {
        reportRunViewBodiesFailure();
        setSkipped((previous) => {
          const ids = new Set(
            previous.result === remote ? previous.ids : undefined
          );
          ids.add(pending.bodyId);
          return { result: remote, ids };
        });
      });
    },
    [onRevealMatch, remote]
  );

  // Keep matchCount/currentMatch in sync as rows/query/caseSensitive change,
  // preserving the current position when it's still valid. This must never
  // reveal a row - jumping the viewport only happens in response to an
  // explicit search/open/navigate so the user can scroll freely otherwise.
  // The one bounded exception is the preference effect below.
  useEffect(() => {
    setState((previous) => {
      const nextMatchCount = matches.length;
      let nextCurrentMatch = previous.currentMatch;
      if (nextMatchCount === 0) {
        nextCurrentMatch = 0;
      } else if (nextCurrentMatch < 1 || nextCurrentMatch > nextMatchCount) {
        nextCurrentMatch = 1;
      }
      const summary = summarizeMatches(matches, nextCurrentMatch, truncated);

      if (
        previous.matchCount === nextMatchCount &&
        previous.currentMatch === nextCurrentMatch &&
        previous.approximate === summary.approximate &&
        previous.approximateTotal === summary.approximateTotal &&
        previous.approximatePosition === summary.approximatePosition &&
        previous.truncated === summary.truncated
      ) {
        return previous;
      }

      return {
        ...previous,
        matchCount: nextMatchCount,
        currentMatch: nextCurrentMatch,
        ...summary,
      };
    });
    // currentMatch too: navigate/search/confirmation move it without
    // recomputing the approximate position, which weighs the matches before it.
  }, [matches, truncated, state.currentMatch]);

  // A paged run's candidates arrive after search() chose among the loaded rows.
  // When an attempt was asked for and they hold a better match, move to it:
  // once, for the same query and page table, and only if the user has not
  // acted since. Declared after the count sync so its position wins.
  useEffect(() => {
    const pending = preferenceRef.current;
    if (
      !pending ||
      !remote ||
      remote.query !== pending.query ||
      remote.caseSensitive !== pending.caseSensitive
    ) {
      return;
    }
    preferenceRef.current = null;
    if (remote.tableRef !== pending.tableRef) {
      return;
    }
    const { preference, shown } = pending;
    const bestIndex = getInitialMatchIndex(matches, preference);
    const best = matches[bestIndex];
    if (
      best &&
      (!shown || rankMatch(best, preference) > rankMatch(shown, preference))
    ) {
      setState((previous) => ({ ...previous, currentMatch: bestIndex + 1 }));
      revealMatch(best, 1, pending);
      return;
    }
    // Staying put: candidates inserted earlier shift the shown match's index.
    const shownIndex = matches.findIndex(
      (match) =>
        match.rowKey === shown?.rowKey &&
        match.field === shown.field &&
        match.start === shown.start
    );
    if (shownIndex >= 0) {
      setState((previous) => ({ ...previous, currentMatch: shownIndex + 1 }));
    }
  }, [matches, remote, revealMatch]);

  // Editing the query, toggling case, or closing drops the preference, along
  // with a candidate it led to that is still loading.
  useEffect(() => {
    const isStale = (preferred: PendingPreference | null | undefined) =>
      !!preferred &&
      (!state.isOpen ||
        preferred.query !== state.query ||
        preferred.caseSensitive !== state.caseSensitive);
    if (isStale(preferenceRef.current)) {
      preferenceRef.current = null;
    }
    if (isStale(confirmRef.current?.preferred)) {
      confirmRef.current = null;
    }
  }, [state.isOpen, state.query, state.caseSensitive]);

  // Finish stepping onto a candidate once its row is no longer a placeholder
  // (page arrived, or the load failed and it was skipped): land on the row's
  // first (or, stepping backwards, last) real match; with none - a false
  // positive - keep stepping in the same direction.
  useEffect(() => {
    const confirmation = confirmRef.current;
    if (!confirmation) {
      return;
    }
    if (matches.some((m) => m.rowKey === confirmation.rowKey && m.pending)) {
      return;
    }
    confirmRef.current = null;
    const { rowKey, rowIndex, direction, preferred } = confirmation;
    const inRow: number[] = [];
    matches.forEach((m, i) => {
      if (m.rowKey === rowKey) inRow.push(i);
    });
    let targetIndex = -1;
    if (inRow.length > 0) {
      targetIndex = direction > 0 ? inRow[0] : inRow[inRow.length - 1];
    } else if (preferred) {
      targetIndex = getNextPreferredIndex(
        matches,
        preferred.preference,
        rowIndex
      );
    }
    if (targetIndex < 0 && matches.length > 0) {
      if (direction > 0) {
        targetIndex = matches.findIndex((m) => m.rowIndex > rowIndex);
        if (targetIndex < 0) targetIndex = 0;
      } else {
        for (let i = matches.length - 1; i >= 0; i--) {
          if (matches[i].rowIndex < rowIndex) {
            targetIndex = i;
            break;
          }
        }
        if (targetIndex < 0) targetIndex = matches.length - 1;
      }
    }
    if (targetIndex < 0) {
      return;
    }
    setState((previous) => ({ ...previous, currentMatch: targetIndex + 1 }));
    revealMatch(matches[targetIndex], direction, preferred);
  }, [matches, revealMatch]);

  const search = useCallback(
    (
      query: string,
      caseSensitive = stateRef.current.caseSensitive,
      preference: OutputFindPreference = {}
    ) => {
      const nextMatches = buildMatches(query, caseSensitive);
      const nextMatchIndex = getInitialMatchIndex(nextMatches, preference);
      const shown = nextMatches[nextMatchIndex];
      const pages = useRunViewPagesStore.getState();
      const awaitsCandidates =
        pages.paged &&
        preference.runIndex !== undefined &&
        !(remote?.query === query && remote.caseSensitive === caseSensitive) &&
        (!shown || rankMatch(shown, preference) < PREFERENCE_RANK.ATTEMPT);
      const pending = {
        preference,
        query,
        caseSensitive,
        tableRef: pages.pageTable,
        shown,
      };
      preferenceRef.current = awaitsCandidates ? pending : null;
      setState((previous) => ({
        ...previous,
        query,
        matchCount: nextMatches.length,
        currentMatch: nextMatches.length > 0 ? nextMatchIndex + 1 : 0,
        caseSensitive,
      }));
      revealMatch(
        shown,
        1,
        preference.runIndex === undefined ? undefined : pending
      );
      return nextMatches;
    },
    [buildMatches, remote, revealMatch]
  );

  const open = useCallback(
    (request?: string | OutputFindOpenRequest) => {
      const nextQuery =
        typeof request === "string"
          ? request
          : (request?.query ?? stateRef.current.query);
      setState((previous) => ({
        ...previous,
        isOpen: true,
        query: nextQuery,
      }));
      if (nextQuery) {
        search(
          nextQuery,
          stateRef.current.caseSensitive,
          typeof request === "object"
            ? {
                preferredTarget: request.preferredTarget,
                ...pickOutputAttempt(request),
              }
            : {}
        );
      }
    },
    [search]
  );

  const close = useCallback(() => {
    preferenceRef.current = null;
    confirmRef.current = null;
    setState(INITIAL_STATE);
  }, []);

  const navigate = useCallback(
    (direction: 1 | -1) => {
      preferenceRef.current = null;
      if (matches.length === 0) {
        return;
      }

      const current = stateRef.current.currentMatch;
      const currentZeroBased = current > 0 ? current - 1 : 0;
      const nextIndex =
        (currentZeroBased + direction + matches.length) % matches.length;

      revealMatch(matches[nextIndex], direction);
      setState((previous) => ({
        ...previous,
        currentMatch: nextIndex + 1,
      }));
    },
    [matches, revealMatch]
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.key === KEYBOARD_KEYS.ENTER) {
        event.preventDefault();
        navigate(event.shiftKey ? -1 : 1);
        return;
      }

      if (event.key === KEYBOARD_KEYS.ESCAPE) {
        event.preventDefault();
        close();
        return;
      }

      if (event.key === KEYBOARD_KEYS.F3) {
        event.preventDefault();
        navigate(event.shiftKey ? -1 : 1);
      }
    },
    [close, navigate]
  );

  const rowDecorations = useMemo(() => {
    const decorations = new Map<string, RowFindDecoration>();
    matches.forEach((match, index) => {
      if (match.pending) return;
      const decoration = decorations.get(match.rowKey) ?? { matches: [] };
      decoration.matches.push({
        start: match.start,
        end: match.end,
        active: state.currentMatch > 0 && index === state.currentMatch - 1,
      });
      decorations.set(match.rowKey, decoration);
    });
    return decorations;
  }, [matches, state.currentMatch]);

  const currentEntry =
    state.currentMatch > 0 ? (matches[state.currentMatch - 1] ?? null) : null;
  const activeMatch = currentEntry?.pending ? null : currentEntry;

  useEffect(() => {
    if (externalRequest?.query.trim()) {
      open(externalRequest);
    }
  }, [externalRequest, open]);

  return {
    state,
    setState,
    search,
    open,
    close,
    navigate,
    handleKeyDown,
    rowDecorations,
    activeMatch,
  };
}
