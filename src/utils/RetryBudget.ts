import {
  CONDITION_ACTIONS,
  DEFAULT_ERROR_BEHAVIOR_RETRIES,
} from "../types/DashboardConstants";

export const RETRY_PROMPT_SOURCES = {
  AUTHORED_TEMPLATE: "authoredTemplate",
  SETTINGS_DEFAULT: "settingsDefault",
  LITERAL: "literal",
} as const;

export type RetryPromptSource =
  (typeof RETRY_PROMPT_SOURCES)[keyof typeof RETRY_PROMPT_SOURCES];

export interface RetryBudgetDefaults {
  maxRetries: number;
  retryPrompt?: string;
  passRetryPrompt?: string;
}

export interface ResolvedRetryBudget {
  maxRetries: number;
  retryPrompt: string | undefined;
  retryPromptSource: RetryPromptSource;
  passRetryPrompt: string | undefined;
  passRetryPromptSource: RetryPromptSource;
  canRetry: boolean;
  permittedRetries: number;
  anyRetryBudget: number;
}

/**
 * The end-condition fields that decide its retry budget. `EndCondition` and
 * the dashboard's editor value both satisfy it, so the engine and the editor
 * resolve retries with the same rules.
 */
export interface RetryBudgetCondition {
  maxRetries?: number;
  onFail?: string;
  onPass?: string;
  retryPrompt?: string;
  passRetryPrompt?: string;
}

/** Resolve the authored maxRetries value before retry-prompt sources are expanded. */
export function resolveRetryBudgetMaxRetries(
  endCondition: RetryBudgetCondition,
  defaultMaxRetries: number
): number {
  if (endCondition.maxRetries !== undefined) return endCondition.maxRetries;
  if (
    endCondition.onFail === CONDITION_ACTIONS.RETRY ||
    endCondition.onPass === CONDITION_ACTIONS.RETRY
  ) {
    return DEFAULT_ERROR_BEHAVIOR_RETRIES;
  }
  return endCondition.retryPrompt ? defaultMaxRetries : 0;
}

/**
 * Resolve retry settings and failure-retry eligibility without reading global
 * state.
 */
export function resolveRetryBudget(
  endCondition: RetryBudgetCondition | null | undefined,
  defaults: RetryBudgetDefaults
): ResolvedRetryBudget {
  if (!endCondition) {
    return {
      maxRetries: 0,
      retryPrompt: undefined,
      retryPromptSource: RETRY_PROMPT_SOURCES.LITERAL,
      passRetryPrompt: undefined,
      passRetryPromptSource: RETRY_PROMPT_SOURCES.LITERAL,
      canRetry: false,
      permittedRetries: 0,
      anyRetryBudget: 0,
    };
  }

  const hasRetryPrompt = Boolean(endCondition.retryPrompt);
  const hasMaxRetries = endCondition.maxRetries !== undefined;
  const maxRetries = resolveRetryBudgetMaxRetries(
    endCondition,
    defaults.maxRetries
  );

  const retryPrompt = hasRetryPrompt
    ? endCondition.retryPrompt
    : hasMaxRetries && endCondition.maxRetries !== 0
      ? defaults.retryPrompt || undefined
      : undefined;
  const retryPromptSource = hasRetryPrompt
    ? RETRY_PROMPT_SOURCES.AUTHORED_TEMPLATE
    : retryPrompt
      ? RETRY_PROMPT_SOURCES.SETTINGS_DEFAULT
      : RETRY_PROMPT_SOURCES.LITERAL;
  const hasPassRetryPrompt = Boolean(endCondition.passRetryPrompt);
  const passRetryPrompt =
    (endCondition.passRetryPrompt ?? defaults.passRetryPrompt) || undefined;
  const passRetryPromptSource = hasPassRetryPrompt
    ? RETRY_PROMPT_SOURCES.AUTHORED_TEMPLATE
    : passRetryPrompt
      ? RETRY_PROMPT_SOURCES.SETTINGS_DEFAULT
      : RETRY_PROMPT_SOURCES.LITERAL;
  // An authored onFail decides on its own: only `retry` retries a failure. A
  // retry prompt implies retries only while onFail is left unset.
  const canRetry =
    endCondition.onFail === undefined
      ? Boolean(retryPrompt)
      : endCondition.onFail === CONDITION_ACTIONS.RETRY;
  const canPassRetry = endCondition.onPass === CONDITION_ACTIONS.RETRY;

  return {
    maxRetries,
    retryPrompt,
    retryPromptSource,
    passRetryPrompt,
    passRetryPromptSource,
    canRetry,
    permittedRetries: canRetry ? maxRetries : 0,
    anyRetryBudget: canRetry || canPassRetry ? maxRetries : 0,
  };
}

/**
 * The action a failing end condition takes, as the engine applies it. An unset
 * `onFail` is not plain `stopWorkflow`: when the resolved budget permits
 * failure retries (a retry prompt, authored or the settings default, plus a
 * non-zero `maxRetries`), the condition retries first and stops the workflow
 * only once that budget is spent. An authored `onFail` is returned as is.
 */
export function resolveEffectiveEndConditionOnFail(
  endCondition: RetryBudgetCondition,
  defaults: RetryBudgetDefaults
): string {
  if (endCondition.onFail !== undefined) return endCondition.onFail;
  return resolveRetryBudget(endCondition, defaults).permittedRetries !== 0
    ? CONDITION_ACTIONS.RETRY
    : CONDITION_ACTIONS.STOP_WORKFLOW;
}
