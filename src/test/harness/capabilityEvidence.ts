/**
 * Which live harness test backs each published capability claim.
 *
 * Shared by `capabilities.harness.test.ts` (`CAPABILITY_SUITE_REFERENCE`),
 * which proves the claims against real CLIs, and the
 * `HarnessCapabilityRegistry` unit test, which requires every claim's
 * `verification` to name a harness test unless it is listed below.
 */

import {
  HEADLESS_STEERING_SUITE_REFERENCE,
  INLINE_CONFIG_SUITE_REFERENCE,
  type CapabilityDeclaration,
  type HarnessCapabilityFacts,
} from "../../types/CompatibilityTypes";
import {
  CAPABILITY_FIDELITIES,
  HEADLESS_CONTROL_CAPABILITY_PATHS,
  type HarnessId,
} from "../../types/DashboardConstants";

/** `domain.key` path of a capability declaration, e.g. `hooks.stop`. */
export type CapabilityPath = string;

/** Every declaration in `capabilities` that is not `unsupported`, by path. */
export function collectClaims(
  capabilities: HarnessCapabilityFacts | undefined
): Map<CapabilityPath, CapabilityDeclaration> {
  const claims = new Map<CapabilityPath, CapabilityDeclaration>();
  const walk = (value: unknown, prefix: string): void => {
    if (!value || typeof value !== "object") return;
    if ("fidelity" in value && "mechanism" in value) {
      const declaration = value as CapabilityDeclaration;
      if (declaration.fidelity !== CAPABILITY_FIDELITIES.UNSUPPORTED) {
        claims.set(prefix, declaration);
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      walk(child, prefix ? `${prefix}.${key}` : key);
    }
  };
  walk(capabilities, "");
  return claims;
}

const REASONING_EFFORT_UNPROVEN_PATH = "reasoning.effort";
const REASONING_EFFORT_UNPROVEN_REASON =
  "Adapter passing lands in a later round of dev/backlog/REASONING_EFFORT_PROPERTY_PLAN.md; a live case replaces this entry then.";

/**
 * Claims the suite cannot trigger with a short, cheap case. Their
 * declarations stay `kind: "manual"`, and the suite reports instead of
 * asserting them.
 */
export const UNPROVEN_CLAIMS: Partial<
  Record<HarnessId, Partial<Record<CapabilityPath, string>>>
> = {
  "codex-cli": {
    [REASONING_EFFORT_UNPROVEN_PATH]: REASONING_EFFORT_UNPROVEN_REASON,
    "sandbox.terminal":
      "dev/implemented/HARNESS_SANDBOX_PLAN.md#phase-0-results-2026-11-03-macos",
  },
  "claude-cli": {
    [REASONING_EFFORT_UNPROVEN_PATH]: REASONING_EFFORT_UNPROVEN_REASON,
    "sandbox.terminal":
      "dev/implemented/HARNESS_SANDBOX_PLAN.md#phase-0-results-2026-11-03-macos",
  },
  "copilot-cli": {
    [REASONING_EFFORT_UNPROVEN_PATH]: REASONING_EFFORT_UNPROVEN_REASON,
    "hooks.error":
      "errorOccurred fires only for a model-call or tool-execution failure inside a session; an unknown model is rejected before the session starts, and a failing tool call is an ordinary tool result.",
  },
  "antigravity-cli": {
    [REASONING_EFFORT_UNPROVEN_PATH]: REASONING_EFFORT_UNPROVEN_REASON,
    "mcp.perServerToolFiltering":
      "dev/implemented/ANTIGRAVITY_PERMISSION_RULES_PLAN.md#translating-patterns",
  },
  "opencode-cli": {
    [REASONING_EFFORT_UNPROVEN_PATH]: REASONING_EFFORT_UNPROVEN_REASON,
  },
  "qwen-cli": {
    [REASONING_EFFORT_UNPROVEN_PATH]: REASONING_EFFORT_UNPROVEN_REASON,
  },
};

/**
 * Claims a sibling harness suite proves for every harness that declares them,
 * so `capabilities.harness.test.ts` has no case of its own for them. Each
 * value is the suite that generates the cases.
 */
export const OTHER_SUITE_CLAIMS: Readonly<Record<CapabilityPath, string>> = {
  "sandbox.terminal": "src/test/harness/sandbox.harness.test.ts",
  [HEADLESS_CONTROL_CAPABILITY_PATHS.STEERING]:
    HEADLESS_STEERING_SUITE_REFERENCE,
  // Deny still blocks and an unlisted chained command runs under the judge;
  // Codex's cases prove the reviewer-approved sandbox escalation instead.
  "permissions.autoMode": INLINE_CONFIG_SUITE_REFERENCE,
};

/**
 * Capability claims known to be broken upstream. Registry verification skips
 * these while live cases may assert the documented failure shape on affected
 * platforms; remove each entry when its reference is resolved.
 */
export const KNOWN_BROKEN_CLAIMS: Partial<
  Record<HarnessId, Partial<Record<CapabilityPath, string>>>
> = {};
