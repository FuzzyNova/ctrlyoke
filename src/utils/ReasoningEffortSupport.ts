/**
 * Per-harness reasoning-effort facts: which levels a harness accepts, how it
 * reacts to a level it doesn't, and which `additionalArgs` already set one.
 *
 * Single source for `CompatibilityAnalyzer` (author-time) and, in a later
 * round, the launch-time adapters. Lives here rather than in `ModelConstants.ts`
 * because `sync-models:discover` rewrites that file wholesale.
 *
 * Values are from the probes in `dev/backlog/REASONING_EFFORT_PROPERTY_PLAN.md`
 * ("What each harness supports", 2026-12-18).
 */

import {
  HARNESS_IDS,
  REASONING_EFFORT_LEVELS,
  type HarnessId,
} from "../types/DashboardConstants";
import { getCliFlagValues, hasCliFlag } from "./CliArgParser";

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

export function reasoningEffortNeedsModel(harnessId: HarnessId): boolean {
  return HARNESS_REASONING_EFFORT_SUPPORT[harnessId].needsModel;
}

interface ModelReasoningEfforts {
  levels?: readonly string[];
  defaultLevel?: string;
}

/**
 * What each harness reported per model (Codex `model/list`, OpenCode variants).
 * `ModelRegistry` fills it after discovery; this module stays free of that
 * import so the CLI and MCP server can load it. Empty until discovery runs,
 * which is when the per-harness lists apply.
 */
const modelReasoningEfforts = new Map<
  HarnessId,
  ReadonlyMap<string, ModelReasoningEfforts>
>();

/** Replace what a harness reported per model. Models without levels are skipped. */
export function setModelReasoningEfforts(
  harnessId: HarnessId,
  models: readonly {
    value: string;
    reasoningEfforts?: readonly string[];
    defaultReasoningEffort?: string;
  }[]
): void {
  const reported = new Map<string, ModelReasoningEfforts>();
  for (const model of models) {
    const levels = model.reasoningEfforts?.length
      ? model.reasoningEfforts
      : undefined;
    if (levels || model.defaultReasoningEffort) {
      reported.set(model.value, {
        ...(levels ? { levels } : {}),
        ...(model.defaultReasoningEffort
          ? { defaultLevel: model.defaultReasoningEffort }
          : {}),
      });
    }
  }
  modelReasoningEfforts.set(harnessId, reported);
}

/**
 * The levels the harness accepts for a model: the model's own list when the
 * harness reported one, else the harness's list, else every known level.
 */
export function acceptedReasoningEfforts(
  harnessId: HarnessId,
  model?: string
): readonly string[] {
  const reported = model
    ? modelReasoningEfforts.get(harnessId)?.get(model)?.levels
    : undefined;
  return (
    reported ??
    HARNESS_REASONING_EFFORT_SUPPORT[harnessId].levels ??
    REASONING_EFFORT_LEVELS
  );
}

/** The level a model runs at when none is asked for, if the harness reported it. */
export function defaultReasoningEffort(
  harnessId: HarnessId,
  model?: string
): string | undefined {
  return model
    ? modelReasoningEfforts.get(harnessId)?.get(model)?.defaultLevel
    : undefined;
}

export function isReasoningEffortAccepted(
  harnessId: HarnessId,
  level: string,
  model?: string
): boolean {
  return acceptedReasoningEfforts(harnessId, model).includes(level);
}

/** Codex's legacy `-c` key for the effort (interactive TUI). */
const CODEX_EFFORT_CONFIG_KEY = "model_reasoning_effort";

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
    default:
      // OpenCode sets effort through the model's `#variant`, Qwen through a
      // settings key: neither has an `additionalArgs` flag.
      return false;
  }
}

/** Effort tiers Antigravity bakes into its model IDs (`gemini-4-neon-high`). */
const ANTIGRAVITY_MODEL_SUFFIX = /^(.+)-(low|medium|high|xhigh)$/;

/** The base ID and effort of an Antigravity model ID with an effort suffix. */
export function splitAntigravityModelEffort(
  model: string | undefined
): { base: string; effort: string } | undefined {
  const match = model ? ANTIGRAVITY_MODEL_SUFFIX.exec(model) : null;
  return match ? { base: match[1], effort: match[2] } : undefined;
}
