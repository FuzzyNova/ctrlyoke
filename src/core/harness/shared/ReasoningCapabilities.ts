import {
  REASONING_CAVEAT_CODE,
  capabilitySuiteVerification,
  type CapabilityDeclaration,
  type ReasoningCaveatCode,
} from "../../../types/CompatibilityTypes";
import {
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_BASES,
  CAPABILITY_VERIFICATION_KINDS,
  HARNESS_IDS,
  REASONING_CAPABILITY_KEYS,
  type HarnessId,
} from "../../../types/DashboardConstants";

const REASONING_PLAN_REFERENCE =
  "dev/backlog/REASONING_EFFORT_PROPERTY_PLAN.md#what-each-harness-supports-probed-2026-12-18";

interface ReasoningEffortDeclarationSpec {
  mechanism: CapabilityDeclaration["mechanism"];
  /** The CLI version the plan's probe ran against. */
  verifiedVersions: readonly string[];
  /**
   * What the harness does with a level it rejects, or what limits the
   * capability. Doesn't limit it unless `fidelity` is `partial`.
   */
  caveatCode: ReasoningCaveatCode;
  fidelity: CapabilityDeclaration["fidelity"];
  /**
   * `capabilities.harness.test.ts` has a live case showing the harness runs at
   * the effort ctrlyoke passes. Set it in the commit that adds the case.
   */
  provenByHarnessSuite?: boolean;
}

/**
 * Each harness's `reasoning.effort` declaration, from the plan's probes. The
 * evidence is the CLI's own effort setting; no live case proves ctrlyoke passes
 * it for the harnesses without `provenByHarnessSuite` (`UNPROVEN_CLAIMS`).
 */
const REASONING_EFFORT_DECLARATIONS: Record<
  HarnessId,
  ReasoningEffortDeclarationSpec
> = {
  // `--effort`; an unknown value warns and runs at the default.
  [HARNESS_IDS.CLAUDE_CLI]: {
    mechanism: CAPABILITY_MECHANISMS.TRANSLATED_CLI,
    verifiedVersions: [">=2.1.352"],
    caveatCode: REASONING_CAVEAT_CODE.UNKNOWN_LEVEL_USES_DEFAULT,
    fidelity: CAPABILITY_FIDELITIES.EXACT,
    provenByHarnessSuite: true,
  },
  // `effort` on `turn/start` (headless) and `-c model_reasoning_effort` (TUI).
  [HARNESS_IDS.CODEX_CLI]: {
    mechanism: CAPABILITY_MECHANISMS.MIXED,
    verifiedVersions: [">=0.178.0"],
    caveatCode: REASONING_CAVEAT_CODE.UNKNOWN_LEVEL_USES_DEFAULT,
    fidelity: CAPABILITY_FIDELITIES.EXACT,
    provenByHarnessSuite: true,
  },
  // `--reasoning-effort`; levels depend on the model.
  [HARNESS_IDS.COPILOT_CLI]: {
    mechanism: CAPABILITY_MECHANISMS.TRANSLATED_CLI,
    verifiedVersions: [">=1.0.128"],
    caveatCode: REASONING_CAVEAT_CODE.UNKNOWN_LEVEL_USES_DEFAULT,
    fidelity: CAPABILITY_FIDELITIES.EXACT,
    provenByHarnessSuite: true,
  },
  // `--effort`; an invalid value fails the launch.
  [HARNESS_IDS.ANTIGRAVITY_CLI]: {
    mechanism: CAPABILITY_MECHANISMS.TRANSLATED_CLI,
    verifiedVersions: [">=1.6.0"],
    caveatCode: REASONING_CAVEAT_CODE.UNSUPPORTED_LEVEL_FAILS_LAUNCH,
    fidelity: CAPABILITY_FIDELITIES.EXACT,
    provenByHarnessSuite: true,
  },
  // The model's `#variant`: needs a model, and an unavailable variant fails the launch.
  [HARNESS_IDS.OPENCODE_CLI]: {
    mechanism: CAPABILITY_MECHANISMS.TRANSLATED_CLI,
    verifiedVersions: [">=2.6.3"],
    caveatCode: REASONING_CAVEAT_CODE.NEEDS_MODEL,
    fidelity: CAPABILITY_FIDELITIES.PARTIAL,
  },
  // `model.reasoningEffort` in the per-launch system settings.
  [HARNESS_IDS.QWEN_CLI]: {
    mechanism: CAPABILITY_MECHANISMS.WORKSPACE_CONFIG,
    verifiedVersions: [">=0.30.6"],
    caveatCode: REASONING_CAVEAT_CODE.UNKNOWN_LEVEL_USES_DEFAULT,
    fidelity: CAPABILITY_FIDELITIES.EXACT,
  },
};

/** The `reasoning` capability domain for a harness adapter's `capabilities`. */
export function reasoningEffortCapabilities(harnessId: HarnessId): {
  [REASONING_CAPABILITY_KEYS.EFFORT]: CapabilityDeclaration;
} {
  const spec = REASONING_EFFORT_DECLARATIONS[harnessId];
  return {
    [REASONING_CAPABILITY_KEYS.EFFORT]: {
      fidelity: spec.fidelity,
      mechanism: spec.mechanism,
      caveatCode: spec.caveatCode,
      verification: spec.provenByHarnessSuite
        ? capabilitySuiteVerification([...spec.verifiedVersions])
        : {
            kind: CAPABILITY_VERIFICATION_KINDS.MANUAL,
            reference: REASONING_PLAN_REFERENCE,
            basis: CAPABILITY_VERIFICATION_BASES.CLI_VERSION,
            verifiedVersions: [...spec.verifiedVersions],
          },
    },
  };
}
