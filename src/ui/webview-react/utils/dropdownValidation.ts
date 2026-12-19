import type {
  AgentOption,
  ModelOption,
  SkillOption,
} from "@store/settingsStore";
import type { HarnessId } from "../types/messages";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  HARNESS_IDS,
  UI_PLATFORM_LABELS,
  type UiPlatform,
} from "@root/types/DashboardConstants";
import { splitAntigravityModelEffort } from "@root/utils/AntigravityModelFamilies";
import { isShellAvailableOnPlatform } from "@root/utils/ShellCatalog";
import { isWorkflowVariablePlaceholder } from "./wholeValueVariables";

function isKnownName(
  value: string,
  options: ReadonlyArray<{ name: string }>
): boolean {
  return options.some((option) => option.name === value);
}

export { isWorkflowVariablePlaceholder } from "./wholeValueVariables";

/**
 * Antigravity lists one entry per family (`gemini-4-neon`), but a workflow may
 * still store an ID that carries the tier (`gemini-4-neon-high`), which agy accepts.
 */
function isStoredAntigravitySuffixedModel(
  model: string,
  harness: HarnessId,
  modelOptions: ReadonlyArray<ModelOption>
): boolean {
  if (harness !== HARNESS_IDS.ANTIGRAVITY_CLI) return false;
  const base = splitAntigravityModelEffort(model)?.base;
  return !!base && modelOptions.some((option) => option.value === base);
}

/** Returns a warning when an explicit model is unavailable for its harness. */
export function modelWarning(
  model: string | null | undefined,
  harness: HarnessId,
  modelOptions: ReadonlyArray<ModelOption>
): string | null {
  // An empty list represents a pending discovery result, not proof that a
  // configured model is invalid.
  if (
    !model ||
    isWorkflowVariablePlaceholder(model) ||
    modelOptions.length === 0 ||
    modelOptions.some((option) => option.value === model) ||
    isStoredAntigravitySuffixedModel(model, harness, modelOptions)
  ) {
    return null;
  }

  return `Model "${model}" is not available for ${harness}.`;
}

/** Returns a warning when an explicit agent is not currently discovered. */
export function agentWarning(
  agent: string | null | undefined,
  availableAgents: ReadonlyArray<AgentOption>
): string | null {
  if (
    !agent ||
    isWorkflowVariablePlaceholder(agent) ||
    availableAgents.some((available) => available.name === agent)
  ) {
    return null;
  }

  return `Agent "${agent}" is not available in this workspace.`;
}

/** Returns a warning when one or more explicit skills are not currently discovered. */
export function skillsWarning(
  skills: string[] | null | undefined,
  availableSkills: ReadonlyArray<SkillOption>
): string | null {
  if (!skills || skills.length === 0) {
    return null;
  }

  const missingSkills = skills.filter(
    (skill) =>
      !isWorkflowVariablePlaceholder(skill) &&
      !isKnownName(skill, availableSkills)
  );
  if (missingSkills.length === 0) {
    return null;
  }

  const label = missingSkills.length === 1 ? "skill" : "skills";
  return `${missingSkills.length} ${label} not found: ${missingSkills
    .map((skill) => `"${skill}"`)
    .join(", ")}.`;
}

/**
 * Returns a warning when a pinned per-script shell is not normally installed
 * on this platform — a workflow authored on macOS pinning `zsh`, opened on
 * Windows. Informational only: the value is preserved and still runs wherever
 * that shell does exist, and an unrecognized custom path never warns because
 * ctrlyoke cannot know what it is.
 */
export function shellWarning(
  shell: string | null | undefined,
  platform: UiPlatform
): string | null {
  if (!shell || isShellAvailableOnPlatform(shell, platform)) {
    return null;
  }

  return `Shell "${shell}" is not typically available on ${UI_PLATFORM_LABELS[platform]}.`;
}

export type ValidationSeverity = "warning" | "error";

/**
 * Returns the consistent border token for a dropdown warning or input error.
 * The error variant preserves PriorContextSelect's hard syntax-validation UI.
 */
export function dropdownBorderClass(
  validation: string | boolean | null | undefined,
  severity: ValidationSeverity = "warning"
): string {
  if (severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR) {
    return validation ? "border-input-error-border" : "border-input-border";
  }

  return validation ? "border-warning-fg" : "border-dropdown-border";
}

/** Returns the consistent text token for a dropdown warning or input error. */
export function dropdownWarningClass(
  warning: string | null | undefined,
  severity: ValidationSeverity = "warning"
): string {
  if (!warning) {
    return "text-description-fg";
  }
  return severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    ? "text-error-fg"
    : "text-warning-fg";
}

/** Returns the codicon name that matches a dropdown validation severity. */
export function dropdownWarningIcon(
  severity: ValidationSeverity = "warning"
): string {
  return severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    ? "error"
    : "warning";
}
