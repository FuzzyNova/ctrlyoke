/**
 * Per-harness reasoning-effort facts: which levels a harness accepts, how it
 * reacts to a level it doesn't, and which `additionalArgs` already set one.
 *
 * Single source for `CompatibilityAnalyzer` (author-time) and, in a later
 * round, the launch-time adapters. Lives here rather than in `ModelConstants.ts`
 * because `sync-models:discover` rewrites that file wholesale.
 *
 * Values are from the probes in `dev/implemented/REASONING_EFFORT_PROPERTY_PLAN.md`
 * ("What each harness supports", 2026-12-18).
 */

import {
  HARNESS_IDS,
  ANTIGRAVITY_CLI_MODELS,
  REASONING_EFFORT_LEVELS,
  type HarnessId,
} from "../types/DashboardConstants";
import { getCliFlagValues, hasCliFlag } from "./CliArgParser";
import { splitAntigravityModelEffort } from "./AntigravityModelFamilies";
import type {
  ModelReasoningEffort,
  ModelReasoningEffortLookup,
} from "../types/CapabilitiesTypes";

/** What a harness does with an effort level it doesn't accept. */
export const REASONING_EFFORT_REJECTION = {
  /** The launch fails (exit 1); ctrlyoke fails the step first with a clearer message. */
  FAILS_LAUNCH: "failsLaunch",
  /** The harness warns and runs at its default; ctrlyoke warns and sends nothing. */
  USES_DEFAULT: "usesDefault",
} as const;
export type ReasoningEffortRejection =
  (typeof REASONING_EFFORT_REJECTION)[keyof typeof REASONING_EFFORT_REJECTION];

interface HarnessReasoningEffortSupport {
  /**
   * Levels every model of the harness accepts. `null` when the levels are per
   * model (Codex `model/list`, OpenCode `GET /api/model`): until those lists
   * are read, any known level is accepted.
   */
  readonly levels: readonly string[] | null;
  readonly rejection: ReasoningEffortRejection;
  /** The effort is set through the model flag, so no model means nothing to set. */
  readonly needsModel: boolean;
  /** The effort travels in the per-launch settings file, which needs a workspace folder. */
  readonly needsWorkspace?: boolean;
}

const HARNESS_REASONING_EFFORT_SUPPORT: Record<
  HarnessId,
  HarnessReasoningEffortSupport
> = {
  [HARNESS_IDS.CLAUDE_CLI]: {
    levels: ["low", "medium", "high", "xhigh", "max"],
    rejection: REASONING_EFFORT_REJECTION.USES_DEFAULT,
    needsModel: false,
  },
  [HARNESS_IDS.CODEX_CLI]: {
    levels: null,
    rejection: REASONING_EFFORT_REJECTION.USES_DEFAULT,
    needsModel: false,
  },
  [HARNESS_IDS.COPILOT_CLI]: {
    levels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    rejection: REASONING_EFFORT_REJECTION.USES_DEFAULT,
    needsModel: false,
  },
  [HARNESS_IDS.ANTIGRAVITY_CLI]: {
    levels: ["none", "low", "medium", "high", "xhigh", "max"],
    rejection: REASONING_EFFORT_REJECTION.FAILS_LAUNCH,
    needsModel: false,
  },
  [HARNESS_IDS.OPENCODE_CLI]: {
    levels: null,
    rejection: REASONING_EFFORT_REJECTION.FAILS_LAUNCH,
    needsModel: true,
  },
  [HARNESS_IDS.QWEN_CLI]: {
    levels: ["none", "low", "medium", "high", "xhigh", "max"],
    rejection: REASONING_EFFORT_REJECTION.USES_DEFAULT,
    needsModel: false,
    needsWorkspace: true,
  },
};

/** Static levels for a harness, or undefined when levels are reported per model. */
export function harnessReasoningEfforts(
  harnessId: HarnessId
): readonly string[] | undefined {
  return HARNESS_REASONING_EFFORT_SUPPORT[harnessId].levels ?? undefined;
}

export function reasoningEffortRejection(
  harnessId: HarnessId
): ReasoningEffortRejection {
  return HARNESS_REASONING_EFFORT_SUPPORT[harnessId].rejection;
}

export function reasoningEffortNeedsWorkspace(harnessId: HarnessId): boolean {
  return HARNESS_REASONING_EFFORT_SUPPORT[harnessId].needsWorkspace === true;
}

/** Separates an OpenCode model ID from its variant: `provider/model#variant`. */
export const OPENCODE_VARIANT_SEPARATOR = "#";

/** An OpenCode model ID split into the bare model and the `#variant` it carries. */
export function splitOpenCodeModel(model: string): {
  base: string;
  variant?: string;
} {
  const at = model.indexOf(OPENCODE_VARIANT_SEPARATOR);
  if (at < 0) return { base: model };
  const variant = model.slice(at + OPENCODE_VARIANT_SEPARATOR.length);
  return { base: model.slice(0, at), ...(variant ? { variant } : {}) };
}

/** `model` with its variant replaced by `suffix` (`#low`); a written variant never stacks. */
export function withOpenCodeVariantSuffix(
  model: string,
  suffix: string
): string {
  return `${splitOpenCodeModel(model).base}${suffix}`;
}

export function reasoningEffortNeedsModel(harnessId: HarnessId): boolean {
  return HARNESS_REASONING_EFFORT_SUPPORT[harnessId].needsModel;
}

function findModelReasoningEffort(
  lookup: ModelReasoningEffortLookup | undefined,
  harnessId: HarnessId,
  model?: string
): ModelReasoningEffort | undefined {
  if (!model) return undefined;
  const entries = lookup?.[harnessId];
  if (
    harnessId === HARNESS_IDS.ANTIGRAVITY_CLI &&
    (!entries || entries.length === 0)
  ) {
    const staticEntries = ANTIGRAVITY_CLI_MODELS.slice(1);
    const exactStatic = staticEntries.find((entry) => entry.value === model);
    if (exactStatic) return exactStatic;
    // Existing workflows may still store a suffixed model ID. Resolve it to
    // the static family entry before applying the harness-wide fallback.
    const staticBase = splitAntigravityModelEffort(model)?.base;
    return staticBase
      ? staticEntries.find((entry) => entry.value === staticBase)
      : undefined;
  }
  const exact = entries?.find((entry) => entry.value === model);
  if (exact || harnessId !== HARNESS_IDS.ANTIGRAVITY_CLI) return exact;
  // A stored suffixed ID (`gemini-4-neon-high`) has its family's levels.
  const base = splitAntigravityModelEffort(model)?.base;
  return base ? entries?.find((entry) => entry.value === base) : undefined;
}

/**
 * The levels the harness accepts for a model: the model's own list when the
 * harness reported one, else the harness's list, else every known level. A
 * reported empty list means the model offers no levels and accepts none.
 */
export function acceptedReasoningEfforts(
  harnessId: HarnessId,
  model?: string,
  lookup?: ModelReasoningEffortLookup
): readonly string[] {
  const reported = findModelReasoningEffort(
    lookup,
    harnessId,
    model
  )?.reasoningEfforts;
  return (
    reported ?? harnessReasoningEfforts(harnessId) ?? REASONING_EFFORT_LEVELS
  );
}

/** The level a model runs at when none is asked for, if the harness reported it. */
export function modelDefaultReasoningEffort(
  lookup: ModelReasoningEffortLookup | undefined,
  harnessId: HarnessId,
  model?: string
): string | undefined {
  return findModelReasoningEffort(lookup, harnessId, model)
    ?.defaultReasoningEffort;
}

/** Codex's legacy `-c` key for the effort (interactive TUI). */
const CODEX_EFFORT_CONFIG_KEY = "model_reasoning_effort";
const OPENCODE_VARIANT_FLAGS = ["--variant"] as const;
const OPENCODE_MODEL_FLAGS = ["-m", "--model"] as const;

/** Whether `additionalArgs` already sets this harness's effort. */
export function additionalArgsSetReasoningEffort(
  harnessId: HarnessId,
  additionalArgs: string | undefined
): boolean {
  if (!additionalArgs) return false;
  switch (harnessId) {
    case HARNESS_IDS.CLAUDE_CLI:
    case HARNESS_IDS.ANTIGRAVITY_CLI:
      return hasCliFlag(additionalArgs, ["--effort"]);
    case HARNESS_IDS.COPILOT_CLI:
      return hasCliFlag(additionalArgs, ["--reasoning-effort"]);
    case HARNESS_IDS.CODEX_CLI:
      return getCliFlagValues(additionalArgs, ["-c", "--config"]).some(
        (value) => value.trim().startsWith(`${CODEX_EFFORT_CONFIG_KEY}=`)
      );
    case HARNESS_IDS.OPENCODE_CLI:
      return (
        hasCliFlag(additionalArgs, OPENCODE_VARIANT_FLAGS) ||
        getCliFlagValues(additionalArgs, OPENCODE_MODEL_FLAGS).some((model) =>
          model.includes(OPENCODE_VARIANT_SEPARATOR)
        )
      );
    default:
      // Qwen sets effort through a settings key, not an `additionalArgs` flag.
      return false;
  }
}

export { splitAntigravityModelEffort };

/**
 * Whether `model` is one of the `listed` model values for the harness.
 * Antigravity lists one entry per family, so a stored ID that carries its tier
 * (`gemini-4-neon-high`), which agy still accepts, counts when its family is listed.
 */
export function isListedHarnessModel(
  harnessId: string | undefined,
  model: string,
  listed: readonly string[]
): boolean {
  if (listed.includes(model)) return true;
  if (harnessId !== HARNESS_IDS.ANTIGRAVITY_CLI) return false;
  const base = splitAntigravityModelEffort(model)?.base;
  return !!base && listed.includes(base);
}
