import {
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  HARNESS_IDS,
  REASONING_CAPABILITY_KEYS,
  type HarnessId,
} from "./DashboardConstants";
import {
  COMPATIBILITY_DIAGNOSTIC_CODES,
  getCompatibilityDiagnosticMessage,
  getCompatibilityDiagnosticRemediation,
  type CapabilityDeclaration,
  type CompatibilityDiagnostic,
  type CompatibilityDiagnosticSeverity,
  type EffectiveCapabilityState,
} from "./CompatibilityTypes";
import {
  REASONING_EFFORT_REJECTION,
  acceptedReasoningEfforts,
  additionalArgsSetReasoningEffort,
  reasoningEffortNeedsModel,
  reasoningEffortNeedsWorkspace,
  reasoningEffortRejection,
  splitAntigravityModelEffort,
  splitOpenCodeModel,
} from "../utils/ReasoningEffortSupport";
import { MODEL_NONE } from "../utils/ModelConstants";
import type { ModelReasoningEffortLookup } from "./CapabilitiesTypes";

export interface ReasoningEffortDiagnosticInput {
  harnessId: HarnessId;
  /** The resolved `reasoningEffort`; `null`, `undefined` and "" ask for nothing. */
  level: string | null | undefined;
  /** The resolved model; empty when None. */
  model?: string;
  modelReasoningEfforts?: ModelReasoningEffortLookup;
  additionalArgs?: string;
  /**
   * Whether the launch has a workspace folder. Left out where that isn't known
   * (author-time analysis), which skips the check.
   */
  hasWorkspace?: boolean;
  /** The level came from `defaults.reasoningEfforts`, not the workflow or step. */
  fromDefaults: boolean;
  /** The harness's declaration; undefined means it declares no effort support. */
  declaration?: CapabilityDeclaration;
  state?: EffectiveCapabilityState;
}

/**
 * Every problem with the effort a step asks for. Shared by the author-time
 * analyzer and the launch-time plan builder so both report the same fact with
 * the same code and prose. An `error` refuses the launch, and only a level
 * written in the workflow or step can be one: an inherited default the harness
 * can't take is skipped with a warning, like `SANDBOX_DEFAULT_SKIPPED`.
 */
export function reasoningEffortDiagnostics(
  input: ReasoningEffortDiagnosticInput
): CompatibilityDiagnostic[] {
  const { harnessId, level, fromDefaults } = input;
  if (!level) {
    return [];
  }
  // `none` is the model picker's "no --model" value, not a model.
  // OpenCode's `#variant` is not part of the model the levels belong to.
  const named =
    input.model && input.model !== MODEL_NONE ? input.model : undefined;
  const model =
    named && harnessId === HARNESS_IDS.OPENCODE_CLI
      ? splitOpenCodeModel(named).base
      : named;
  const make = (
    code: string,
    severity: CompatibilityDiagnosticSeverity
  ): CompatibilityDiagnostic => {
    const remediation = getCompatibilityDiagnosticRemediation(code);
    return {
      code,
      severity,
      harnessId,
      capability: REASONING_CAPABILITY_KEYS.EFFORT,
      state: input.state ?? {
        fidelity:
          input.declaration?.fidelity ?? CAPABILITY_FIDELITIES.UNSUPPORTED,
        mechanism: input.declaration?.mechanism ?? CAPABILITY_MECHANISMS.NONE,
        verification: CAPABILITY_VERIFICATION_STATUSES.UNKNOWN,
      },
      message: getCompatibilityDiagnosticMessage(code, {
        harnessId,
        capability: REASONING_CAPABILITY_KEYS.EFFORT,
        caveatCode: input.declaration?.caveatCode,
        reasoningEffort: level,
        ...(model ? { model } : {}),
      }),
      ...(remediation ? { remediation } : {}),
    };
  };
  const warning = COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING;
  const skipped = (): CompatibilityDiagnostic[] => [
    make(
      COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_DEFAULT_SKIPPED,
      warning
    ),
  ];

  if (
    !input.declaration ||
    input.declaration.fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED
  ) {
    return fromDefaults
      ? skipped()
      : [
          make(
            COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_UNSUPPORTED,
            warning
          ),
        ];
  }

  if (
    !acceptedReasoningEfforts(
      harnessId,
      model,
      input.modelReasoningEfforts
    ).includes(level)
  ) {
    if (fromDefaults) {
      return skipped();
    }
    return [
      make(
        COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED,
        reasoningEffortRejection(harnessId) ===
          REASONING_EFFORT_REJECTION.FAILS_LAUNCH
          ? COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
          : warning
      ),
    ];
  }

  if (reasoningEffortNeedsModel(harnessId) && !model) {
    return [
      make(
        COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_NEEDS_MODEL,
        warning
      ),
    ];
  }

  if (
    input.hasWorkspace === false &&
    reasoningEffortNeedsWorkspace(harnessId)
  ) {
    return [
      make(
        COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_NEEDS_WORKSPACE,
        warning
      ),
    ];
  }

  const diagnostics: CompatibilityDiagnostic[] = [];
  if (additionalArgsSetReasoningEffort(harnessId, input.additionalArgs)) {
    diagnostics.push(
      make(
        COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT,
        warning
      )
    );
  }
  if (harnessId === HARNESS_IDS.ANTIGRAVITY_CLI) {
    const suffix = splitAntigravityModelEffort(model);
    // Only a suffix that disagrees is replaced in a way the user would notice.
    if (suffix && suffix.effort !== level) {
      diagnostics.push(
        make(
          COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_MODEL_SUFFIX_OVERRIDDEN,
          COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO
        )
      );
    }
  }
  return diagnostics;
}

/** Diagnostics after which ctrlyoke sends no effort (the harness default applies). */
const WITHHOLDING_EFFORT_CODES: ReadonlySet<string> = new Set([
  COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_UNSUPPORTED,
  COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED,
  COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_DEFAULT_SKIPPED,
  COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_NEEDS_MODEL,
  COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_NEEDS_WORKSPACE,
  COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT,
]);

/**
 * The single decision of whether ctrlyoke passes an effort: the level to send,
 * or `undefined` for nothing. None (null, absent, "") sends nothing, and so
 * does any diagnostic that says the harness can't take the level as asked, so
 * no CLI receives an unknown value or two values (`additionalArgs` wins).
 * Adapters and mappers never re-derive this.
 */
export function reasoningEffortToSend(
  input: ReasoningEffortDiagnosticInput,
  diagnostics: readonly CompatibilityDiagnostic[] = reasoningEffortDiagnostics(
    input
  )
): string | undefined {
  const { level } = input;
  if (!level) {
    return undefined;
  }
  return diagnostics.some((item) => WITHHOLDING_EFFORT_CODES.has(item.code))
    ? undefined
    : level;
}
