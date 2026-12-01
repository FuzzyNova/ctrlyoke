import type { WorkflowUsageGuard } from "../../../../types/CtrlYokeTypes";
import {
  HARNESS_INFO,
  USAGE_GUARD_ACTIONS,
  type HarnessId,
} from "../../../../types/DashboardConstants";
import type {
  HarnessQuotaSnapshot,
  HarnessUsageWindow,
} from "../../../../types/UsageTypes";
import { getErrorMessage } from "../../../../utils/ErrorUtils";
import { getModelFamily } from "../../../../utils/ModelConstants";
import {
  findQuotaWindowAtThreshold,
  isProviderQuotaFresh,
} from "./UsageSelectionAssist";

/** The usage guard's view of one prompt step about to dispatch. */
export interface UsageGuardStepInput {
  /** The step's effective harness. */
  readonly harnessId: HarnessId;
  /** The step's effective model; undefined means the harness's own default. */
  readonly model: string | undefined;
  /** The step's effective `resumeSession` would resume an existing session. */
  readonly resumesSession: boolean;
}

/** The I/O a usage-guard decision needs, injected so the decision stays testable. */
export interface UsageGuardLookups {
  /** The stored quota of a harness; may throw when it can't be read. */
  readQuota(harnessId: HarnessId): Promise<HarnessQuotaSnapshot | undefined>;
  /** Why a harness can't run, or undefined when it is ready. */
  checkReady(harnessId: HarnessId): Promise<string | undefined>;
  /** The models a harness offers, in its catalog order. */
  modelIds(harnessId: HarnessId): readonly string[];
  /** A manual resume pushed this harness past its full window. */
  isOverridden(harnessId: HarnessId): boolean;
}

/** A once-per-run log line explaining why the guard let a step through. */
export interface UsageGuardNotice {
  readonly key: string;
  readonly message: string;
}

export type UsageGuardDecision =
  | {
      readonly action: typeof USAGE_GUARD_ACTIONS.PROCEED;
      readonly notice?: UsageGuardNotice;
    }
  | {
      readonly action: typeof USAGE_GUARD_ACTIONS.PAUSE;
      readonly window: HarnessUsageWindow;
      /** Why each configured fallback was passed over. */
      readonly skippedFallbacks: readonly string[];
    }
  | {
      readonly action: typeof USAGE_GUARD_ACTIONS.FALL_BACK;
      /** The full window of the step's own harness. */
      readonly window: HarnessUsageWindow;
      readonly harnessId: HarnessId;
      readonly model: string;
      readonly skippedFallbacks: readonly string[];
    };

/**
 * The first model `toHarness` offers in the same family as `model` on
 * `fromHarness` (Copilot's `claude-opus-5.5` for Claude Code's `opus`).
 * Undefined when `model` has no known family or `toHarness` has no match, so
 * a fallback never silently switches model family.
 */
export function mapModelToFallbackHarness(
  fromHarness: HarnessId,
  model: string | undefined,
  toHarness: HarnessId,
  modelIds: readonly string[]
): string | undefined {
  if (!model) return undefined;
  const family = getModelFamily(fromHarness, model);
  if (!family) return undefined;
  return modelIds.find((id) => getModelFamily(toHarness, id) === family);
}

/**
 * Decides whether a prompt step proceeds, pauses, or moves to a fallback
 * harness. The step's own harness pauses it only with a fresh window at or
 * over the threshold; missing, stale or unreadable quota proceeds (fail
 * open). Fallbacks are tried in `guard.fallbackHarnesses` order: a fallback
 * qualifies when it isn't the step's own harness, the step's model maps to
 * one of its models by family, it is ready, and its quota has room (missing,
 * stale or unreadable quota counts as room). A step that would resume a
 * session never falls back.
 */
export async function decideUsageGuardAction(
  step: UsageGuardStepInput,
  guard: WorkflowUsageGuard,
  now: number,
  lookups: UsageGuardLookups
): Promise<UsageGuardDecision> {
  const { harnessId } = step;
  if (lookups.isOverridden(harnessId)) {
    return proceed(
      `override:${harnessId}`,
      `Usage guard skipped for ${harnessId}: the run was resumed past its full quota window`
    );
  }
  let quota: HarnessQuotaSnapshot | undefined;
  try {
    quota = await lookups.readQuota(harnessId);
  } catch (error) {
    return proceed(
      `unreadable:${harnessId}`,
      `Usage guard could not read ${harnessId} quota, so it does not pause for it: ${getErrorMessage(error)}`
    );
  }
  if (!quota) {
    return proceed(
      `missing:${harnessId}`,
      `Usage guard has no ${harnessId} quota data, so it does not pause for it`
    );
  }
  const window = findQuotaWindowAtThreshold(
    quota,
    guard.pauseAtPercentUsed,
    now
  );
  if (!window) {
    return isProviderQuotaFresh(quota, now)
      ? { action: USAGE_GUARD_ACTIONS.PROCEED }
      : proceed(
          `stale:${harnessId}`,
          `Usage guard's ${harnessId} quota data is stale or unavailable, so it does not pause for it`
        );
  }

  const fallbacks = guard.fallbackHarnesses ?? [];
  if (fallbacks.length > 0 && step.resumesSession) {
    return {
      action: USAGE_GUARD_ACTIONS.PAUSE,
      window,
      skippedFallbacks: [
        "the step resumes a session, which can't move to another harness",
      ],
    };
  }
  const skippedFallbacks: string[] = [];
  for (const candidate of fallbacks) {
    const skip = await fallbackSkipReason(step, candidate, guard, now, lookups);
    if (typeof skip === "string") {
      skippedFallbacks.push(`${candidate}: ${skip}`);
      continue;
    }
    return {
      action: USAGE_GUARD_ACTIONS.FALL_BACK,
      window,
      harnessId: candidate,
      model: skip.model,
      skippedFallbacks,
    };
  }
  return { action: USAGE_GUARD_ACTIONS.PAUSE, window, skippedFallbacks };
}

/** Why `candidate` can't take the step, or the model it would run. */
async function fallbackSkipReason(
  step: UsageGuardStepInput,
  candidate: HarnessId,
  guard: WorkflowUsageGuard,
  now: number,
  lookups: UsageGuardLookups
): Promise<string | { model: string }> {
  if (candidate === step.harnessId) return "it is the step's own harness";
  const model = mapModelToFallbackHarness(
    step.harnessId,
    step.model,
    candidate,
    lookups.modelIds(candidate)
  );
  if (!model) {
    return step.model
      ? `no model in the same family as ${step.model}`
      : "the step names no model to match";
  }
  const notReady = await lookups.checkReady(candidate);
  if (notReady !== undefined) return `not ready (${notReady})`;
  let quota: HarnessQuotaSnapshot | undefined;
  try {
    quota = await lookups.readQuota(candidate);
  } catch {
    quota = undefined;
  }
  const full = quota
    ? findQuotaWindowAtThreshold(quota, guard.pauseAtPercentUsed, now)
    : undefined;
  if (full) {
    return `${HARNESS_INFO[candidate].name}'s ${full.label} window is ${full.percentUsed ?? 100}% used`;
  }
  return { model };
}

function proceed(key: string, message: string): UsageGuardDecision {
  return { action: USAGE_GUARD_ACTIONS.PROCEED, notice: { key, message } };
}
