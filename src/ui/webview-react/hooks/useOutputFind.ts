import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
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

export interface OutputFindOpenRequest {
  query: string;
  preferredTarget?: OutputMessageTarget | null;
}

function areOutputMessageTargetsEqual(
  left: OutputMessageTarget | undefined,
  right: OutputMessageTarget | null | undefined
): boolean {
  return (
    !!left && !!right && left.kind === right.kind && left.index === right.index
  );
}

function getInitialMatchIndex(
  matches: readonly OutputFindMatch[],
  preferredTarget?: OutputMessageTarget | null
): number {
  if (!preferredTarget) {
    return 0;
  }

  const preferredIndex = matches.findIndex((match) =>
    areOutputMessageTargetsEqual(match.target, preferredTarget)
  );
  return preferredIndex >= 0 ? preferredIndex : 0;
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
    (match: OutputFindMatch | undefined, direction: 1 | -1 = 1) => {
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
    const { rowKey, rowIndex, direction } = confirmation;
    const inRow: number[] = [];
    matches.forEach((m, i) => {
      if (m.rowKey === rowKey) inRow.push(i);
    });
    let targetIndex = -1;
    if (inRow.length > 0) {
      targetIndex = direction > 0 ? inRow[0] : inRow[inRow.length - 1];
    } else if (matches.length > 0) {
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
    revealMatch(matches[targetIndex], direction);
  }, [matches, revealMatch]);

  const search = useCallback(
    (
      query: string,
      caseSensitive = stateRef.current.caseSensitive,
      options?: { preferredTarget?: OutputMessageTarget | null }
    ) => {
      const nextMatches = buildMatches(query, caseSensitive);
      const nextMatchIndex = getInitialMatchIndex(
        nextMatches,
        options?.preferredTarget
      );
      setState((previous) => ({
        ...previous,
        query,
        matchCount: nextMatches.length,
        currentMatch: nextMatches.length > 0 ? nextMatchIndex + 1 : 0,
        caseSensitive,
      }));
      revealMatch(nextMatches[nextMatchIndex]);
      return nextMatches;
    },
    [buildMatches, revealMatch]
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
        search(nextQuery, stateRef.current.caseSensitive, {
          preferredTarget:
            typeof request === "string" ? undefined : request?.preferredTarget,
        });
      }
    },
    [search]
  );

  const close = useCallback(() => {
    setState(INITIAL_STATE);
  }, []);

  const navigate = useCallback(
    (direction: 1 | -1) => {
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
