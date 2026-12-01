import {
  type ParentPriorContextSelector,
  type PriorContext,
  isParentPriorContext,
  isPreviousStepsPriorContext,
} from "../types/CtrlYokeTypes";
import {
  PRIOR_CONTEXT_KEYWORDS,
  PRIOR_CONTEXT_DETAILS,
  PRIOR_CONTEXT_REFERENCE_KINDS,
  type PriorContextDetail,
} from "../types/DashboardConstants";
import {
  isParentPriorContextRef,
  type InlinePriorContextRef,
} from "./FileReferenceParser";

export interface PriorContextSelection {
  context: PriorContext;
  detail: PriorContextDetail;
}

export type PriorContextRequest = PriorContext | PriorContextSelection;

/** Canonical union of prior-context selectors in one prompt. */
export interface PriorContextMerge {
  /** Candidate queue indices needed to resolve `previous` outputs. */
  queueIndices: number[];
  explicitQueueIndices: number[];
  previousCount: number;
  includeAllQueue: boolean;
  includeAllFinalSteps: boolean;
  includePreviousFinalStep: boolean;
  /** Canonical contexts that preserve the merged request semantics. */
  contexts: PriorContext[];
  detailByQueueIndex: Map<number, PriorContextDetail>;
  /**
   * Largest `previous` count requested at full detail. Only those most recent
   * steps render in full; the rest of `previousCount` renders as a summary.
   */
  fullPreviousCount: number;
  allQueueDetail: PriorContextDetail;
  finalStepDetail: PriorContextDetail;
  allFinalStepsDetail: PriorContextDetail;
}

/** Remove repeated queue/final-step items while preserving the first item. */
export function deduplicatePriorContextItems<
  T extends { index: number; type?: string },
>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.type ?? "queue"}:${item.index}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Convert a parsed inline reference to the runtime's shared context shape. A
 * parent-scoped reference becomes `{ parent: <selector> }`, which the local
 * merge never reads as a same-run selector.
 */
export function inlinePriorContextRefToPriorContext(
  ref: InlinePriorContextRef
): PriorContext {
  const selector = inlinePriorContextRefToSelector(ref);
  return isParentPriorContextRef(ref) ? { parent: selector } : selector;
}

function inlinePriorContextRefToSelector(
  ref: InlinePriorContextRef
): ParentPriorContextSelector {
  switch (ref.kind) {
    case PRIOR_CONTEXT_REFERENCE_KINDS.PREVIOUS:
      return ref.count === undefined
        ? PRIOR_CONTEXT_KEYWORDS.PREVIOUS
        : { previous: ref.count };
    case PRIOR_CONTEXT_REFERENCE_KINDS.ALL:
      return PRIOR_CONTEXT_KEYWORDS.ALL;
    case PRIOR_CONTEXT_REFERENCE_KINDS.FINAL_STEP:
      return PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_PREVIOUS;
    case PRIOR_CONTEXT_REFERENCE_KINDS.ALL_FINAL_STEP:
      return PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL;
    case PRIOR_CONTEXT_REFERENCE_KINDS.STEP:
      return ref.indices;
  }
}

export function inlinePriorContextRefToSelection(
  ref: InlinePriorContextRef
): PriorContextSelection {
  return {
    context: inlinePriorContextRefToPriorContext(ref),
    detail: ref.detail ?? PRIOR_CONTEXT_DETAILS.FULL,
  };
}

/**
 * Merge all prior-context selectors used by one prompt. Previous selectors
 * take the largest requested count, explicit step selectors form a union, and
 * repeated indices are removed. The result is shared by runtime resolution
 * and editor preview counting.
 */
export function mergePriorContextReferences(
  requests: readonly PriorContextRequest[],
  groupStartBoundary: number
): PriorContextMerge {
  const explicitQueueIndices = new Set<number>();
  let previousCount = 0;
  let includeAllQueue = false;
  let includeAllFinalSteps = false;
  let includePreviousFinalStep = false;
  let fullPreviousCount = 0;
  let allQueueDetail: PriorContextDetail = PRIOR_CONTEXT_DETAILS.SUMMARY;
  let finalStepDetail: PriorContextDetail = PRIOR_CONTEXT_DETAILS.SUMMARY;
  let allFinalStepsDetail: PriorContextDetail = PRIOR_CONTEXT_DETAILS.SUMMARY;
  const detailByQueueIndex = new Map<number, PriorContextDetail>();

  const setFullWins = (index: number, detail: PriorContextDetail) => {
    if (
      detail === PRIOR_CONTEXT_DETAILS.FULL ||
      !detailByQueueIndex.has(index)
    ) {
      detailByQueueIndex.set(index, detail);
    }
  };
  for (const request of requests) {
    const wrapped =
      typeof request === "object" &&
      !Array.isArray(request) &&
      "context" in request;
    const context = wrapped ? request.context : (request as PriorContext);
    const detail = wrapped ? request.detail : PRIOR_CONTEXT_DETAILS.FULL;
    const requestedPrevious =
      context === PRIOR_CONTEXT_KEYWORDS.PREVIOUS
        ? 1
        : isPreviousStepsPriorContext(context)
          ? context.previous
          : 0;

    if (context === PRIOR_CONTEXT_KEYWORDS.ALL) {
      includeAllQueue = true;
      if (detail === PRIOR_CONTEXT_DETAILS.FULL)
        allQueueDetail = PRIOR_CONTEXT_DETAILS.FULL;
    } else if (requestedPrevious > 0) {
      previousCount = Math.max(previousCount, requestedPrevious);
      if (detail === PRIOR_CONTEXT_DETAILS.FULL)
        fullPreviousCount = Math.max(fullPreviousCount, requestedPrevious);
    } else if (context === PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL) {
      includeAllFinalSteps = true;
      if (detail === PRIOR_CONTEXT_DETAILS.FULL)
        allFinalStepsDetail = PRIOR_CONTEXT_DETAILS.FULL;
    } else if (context === PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_PREVIOUS) {
      includePreviousFinalStep = true;
      if (detail === PRIOR_CONTEXT_DETAILS.FULL)
        finalStepDetail = PRIOR_CONTEXT_DETAILS.FULL;
    } else if (Array.isArray(context)) {
      for (const oneBasedIndex of context) {
        const index = oneBasedIndex - 1;
        if (index >= 0 && index < groupStartBoundary) {
          explicitQueueIndices.add(index);
          setFullWins(index, detail);
        }
      }
    }
  }

  const queueIndices = new Set<number>(explicitQueueIndices);
  if (includeAllQueue || previousCount > 0) {
    for (let index = 0; index < groupStartBoundary; index++) {
      queueIndices.add(index);
    }
  }

  const mergedContexts: PriorContext[] = [];
  if (includeAllQueue) {
    mergedContexts.push(PRIOR_CONTEXT_KEYWORDS.ALL);
  } else if (previousCount > 0) {
    mergedContexts.push({ previous: previousCount });
  }
  const explicitIndices = [...explicitQueueIndices].sort((a, b) => a - b);
  if (explicitIndices.length > 0) {
    mergedContexts.push(explicitIndices.map((index) => index + 1));
  }
  if (includeAllFinalSteps) {
    mergedContexts.push(PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL);
  }
  if (includePreviousFinalStep) {
    mergedContexts.push(PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_PREVIOUS);
  }

  return {
    queueIndices: [...queueIndices].sort((a, b) => a - b),
    explicitQueueIndices: [...explicitQueueIndices].sort((a, b) => a - b),
    previousCount,
    includeAllQueue,
    includeAllFinalSteps,
    includePreviousFinalStep,
    contexts: mergedContexts,
    detailByQueueIndex,
    fullPreviousCount,
    allQueueDetail,
    finalStepDetail,
    allFinalStepsDetail,
  };
}

const MERGED_PRIOR_CONTEXT_PREFIX = "merged:";

/**
 * Encode one prompt's prior-context selections inside the existing opaque
 * token-count reference. Each selection keeps its detail level; the resolver
 * merges them with {@link mergePriorContextReferences}, so full-wins
 * precedence has one implementation.
 */
export function formatMergedPriorContextBody(
  selections: readonly PriorContextSelection[]
): string {
  const unique = [
    ...new Map(
      selections.map((selection) => [JSON.stringify(selection), selection])
    ).values(),
  ];
  return `${MERGED_PRIOR_CONTEXT_PREFIX}${encodeURIComponent(JSON.stringify(unique))}`;
}

/** Decode only bodies produced by {@link formatMergedPriorContextBody}. */
export function parseMergedPriorContextBody(
  body: string
): PriorContextSelection[] | null {
  if (!body.startsWith(MERGED_PRIOR_CONTEXT_PREFIX)) return null;
  try {
    const value: unknown = JSON.parse(
      decodeURIComponent(body.slice(MERGED_PRIOR_CONTEXT_PREFIX.length))
    );
    if (!Array.isArray(value)) return null;
    return value.every(isPriorContextSelectionShape)
      ? (value as PriorContextSelection[])
      : null;
  } catch {
    return null;
  }
}

function isPriorContextSelectionShape(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("context" in value))
    return false;
  const { context, detail } = value as { context: unknown; detail: unknown };
  return (
    Object.values(PRIOR_CONTEXT_DETAILS).includes(
      detail as PriorContextDetail
    ) && isPriorContextShape(context)
  );
}

function isPriorContextShape(value: unknown): boolean {
  if (isParentPriorContext(value)) {
    return true;
  }
  if (typeof value === "string") {
    return Object.values(PRIOR_CONTEXT_KEYWORDS).includes(
      value as (typeof PRIOR_CONTEXT_KEYWORDS)[keyof typeof PRIOR_CONTEXT_KEYWORDS]
    );
  }
  if (Array.isArray(value)) {
    return value.every(
      (index) => Number.isSafeInteger(index) && (index as number) > 0
    );
  }
  if (typeof value === "object" && value !== null && "previous" in value) {
    const previous = (value as { previous?: unknown }).previous;
    return Number.isSafeInteger(previous) && (previous as number) > 0;
  }
  return false;
}
