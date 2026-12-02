import { TIMELINE_ATTEMPT_KINDS } from "../../types/WorkflowTimelineTypes";
import { RUN_OUTPUT_RESOLVER_EVENT_KINDS } from "../../types/DashboardConstants";
import type { AttemptCostEstimate } from "../../types/CtrlYokeTypes";
import type { CliOutput, TokenStats } from "../../types/WebviewMessageTypes";
import { outputTargetKey } from "../../utils/OutputTargetKeys";
import { getOutputContextWindow } from "../../utils/OutputContextWindow";
import {
  foldSettledAttempt,
  getAttemptKey,
  isNewerAttempt,
  isStepAttemptKind,
  type ResolvedRunAttemptValue,
  type RunOutputResolverAttemptEvent,
} from "./RunOutputResolver";

/**
 * The token counts an agent-facing usage report carries. Cost, the context
 * window and the compaction count have their own fields, so they are left out.
 */
export type UsageTokenCounts = Pick<
  TokenStats,
  | "prompt"
  | "completion"
  | "cached"
  | "cacheCreated"
  | "reasoning"
  | "total"
  | "totalConfidence"
>;

export function projectTokenCounts(tokens: TokenStats): UsageTokenCounts {
  const {
    prompt,
    completion,
    cached,
    cacheCreated,
    reasoning,
    total,
    totalConfidence,
  } = tokens;
  return {
    prompt,
    completion,
    ...(cached !== undefined ? { cached } : {}),
    ...(cacheCreated !== undefined ? { cacheCreated } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(totalConfidence !== undefined ? { totalConfidence } : {}),
  };
}

/**
 * Token, cost and context-window facts for a step's last attempt. Every field
 * except `tokens` is left out when the attempt did not record it.
 */
export interface AttemptUsageProjection {
  tokens: UsageTokenCounts;
  cost?: AttemptCostEstimate;
  contextWindow?: { usedTokens: number; size: number; percentUsed: number };
  compactionCount?: number;
}

type UsageSource = Pick<CliOutput, "tokens" | "contextWindow">;

/**
 * The agent-facing context-window shape, with `percentUsed` rounded to one
 * decimal (0 for a non-positive size). Shared by recorded and live readings.
 */
export function projectContextWindow(
  usedTokens: number,
  size: number
): NonNullable<AttemptUsageProjection["contextWindow"]> {
  return {
    usedTokens,
    size,
    percentUsed: size > 0 ? Math.round((usedTokens / size) * 1000) / 10 : 0,
  };
}

/**
 * Projects one attempt's recorded output. `cost` is the estimate already
 * stored in the attempt's token stats at completion (never priced again), and
 * the context window follows `getOutputContextWindow`, so a post-completion
 * follow-up reading wins. Returns `undefined` when nothing was recorded.
 */
export function projectAttemptUsage(
  output: UsageSource | null | undefined
): AttemptUsageProjection | undefined {
  const contextWindow = getOutputContextWindow(output);
  const tokens = output?.tokens;
  if (!tokens) {
    // A follow-up reading with no recorded tokens has no `tokens` to report;
    // zero-filling them would read as a zero-token attempt.
    return undefined;
  }
  return {
    tokens: projectTokenCounts(tokens),
    ...(tokens.cost ? { cost: tokens.cost } : {}),
    ...(contextWindow
      ? {
          contextWindow: projectContextWindow(
            contextWindow.used,
            contextWindow.size
          ),
        }
      : {}),
    ...(tokens.compactionCount !== undefined
      ? { compactionCount: tokens.compactionCount }
      : {}),
  };
}

/** Projection of a resolved attempt (the value `resolveLatestAttempts` returns). */
export function projectResolvedAttemptUsage(
  attempt: Pick<ResolvedRunAttemptValue, "output"> | undefined
): AttemptUsageProjection | undefined {
  return projectAttemptUsage(attempt?.output);
}

/**
 * Folds a settled-attempt stream into the usage of each target's last step
 * attempt, keyed by `outputTargetKey`. Retains one attempt per target.
 */
export async function collectLatestAttemptUsage(
  events: AsyncIterable<RunOutputResolverAttemptEvent>
): Promise<Map<string, AttemptUsageProjection>> {
  const latest = new Map<string, ResolvedRunAttemptValue>();
  for await (const event of events) {
    if (
      event.kind !== RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED ||
      !isStepAttemptKind(event.attempt.kind ?? TIMELINE_ATTEMPT_KINDS.AI)
    ) {
      continue;
    }
    const key = outputTargetKey(event.attempt.target);
    const existing = latest.get(key);
    if (!existing || isNewerAttempt(event.attempt, existing)) {
      latest.set(key, foldSettledAttempt(undefined, event));
    } else if (
      event.continuation &&
      getAttemptKey(existing) === getAttemptKey(event.attempt)
    ) {
      latest.set(key, foldSettledAttempt(existing, event));
    }
  }
  const usage = new Map<string, AttemptUsageProjection>();
  for (const [key, attempt] of latest) {
    const projected = projectResolvedAttemptUsage(attempt);
    if (projected) {
      usage.set(key, projected);
    }
  }
  return usage;
}
