/**
 * Pure rules of the Save as preset dialog (decision 8 of
 * `STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`): name validation, which presets a
 * new one would shadow, which `{word}` names can become params, and building
 * the preset itself.
 */
import { CONDITION_PRESET_NAME_PATTERN } from "@root/types/ConditionPresetResolver";
import { CONDITION_PRESET_PARAM_PATTERN } from "@root/types/ConditionPresetResolver";
import {
  assertNever,
  getStepType,
  type ConditionPreset,
  type StepPreset,
  type WorkflowStep,
} from "@root/types/CtrlYokeTypes";
import {
  STEP_PRESET_SAVE_TARGETS,
  STEP_TYPES,
  type StepPresetSaveTarget,
} from "@root/types/DashboardConstants";
import {
  captureStepPreset,
  findPlaceholderCandidates,
  STEP_PRESET_SOURCES,
  type StepPresetCatalogs,
  type StepPresetSource,
} from "@root/types/StepPresetMaterializer";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";

export const PRESET_NAME_ERRORS = {
  EMPTY: "Enter a name.",
  PATTERN:
    "Start with a letter, then use letters, digits, '_' or '-' (no spaces).",
  RESERVED: (name: string) =>
    `'${name}' is a built-in preset name and is reserved in the library. Choose another name, or save it to this workflow.`,
} as const;

/** The error for `name` saved to `target`, or undefined when it is usable. */
export function validateStepPresetName(
  name: string,
  target: StepPresetSaveTarget,
  builtIns: Readonly<Record<string, unknown>>
): string | undefined {
  if (name.trim() === "") return PRESET_NAME_ERRORS.EMPTY;
  if (!CONDITION_PRESET_NAME_PATTERN.test(name)) {
    return PRESET_NAME_ERRORS.PATTERN;
  }
  // A workflow's own map shadows the built-ins; only the library reserves them.
  if (
    target !== STEP_PRESET_SAVE_TARGETS.WORKFLOW &&
    getDeclaredPreset(builtIns, name)
  ) {
    return PRESET_NAME_ERRORS.RESERVED(name);
  }
  return undefined;
}

const SOURCE_LABELS: Record<StepPresetSource, string> = {
  [STEP_PRESET_SOURCES.WORKFLOW]: "this workflow",
  [STEP_PRESET_SOURCES.WORKSPACE]: "the workspace library",
  [STEP_PRESET_SOURCES.USER]: "the user library",
  [STEP_PRESET_SOURCES.BUILT_IN]: "the built-ins",
};

const TARGET_SOURCE: Record<StepPresetSaveTarget, StepPresetSource> = {
  [STEP_PRESET_SAVE_TARGETS.WORKFLOW]: STEP_PRESET_SOURCES.WORKFLOW,
  [STEP_PRESET_SAVE_TARGETS.WORKSPACE]: STEP_PRESET_SOURCES.WORKSPACE,
  [STEP_PRESET_SAVE_TARGETS.USER]: STEP_PRESET_SOURCES.USER,
};

const LOOKUP_RANK: readonly StepPresetSource[] = [
  STEP_PRESET_SOURCES.WORKFLOW,
  STEP_PRESET_SOURCES.WORKSPACE,
  STEP_PRESET_SOURCES.USER,
  STEP_PRESET_SOURCES.BUILT_IN,
];

const CATALOG_KEYS: Record<StepPresetSource, keyof StepPresetCatalogs> = {
  [STEP_PRESET_SOURCES.WORKFLOW]: "workflow",
  [STEP_PRESET_SOURCES.WORKSPACE]: "workspace",
  [STEP_PRESET_SOURCES.USER]: "user",
  [STEP_PRESET_SOURCES.BUILT_IN]: "builtIns",
};

/**
 * A warning (never an error) when `name` exists in another source, saying which
 * one wins by the lookup order workflow → workspace → user → built-in. The
 * same name in the target itself is the replace confirmation, not a warning.
 */
export function shadowWarning(
  name: string,
  target: StepPresetSaveTarget,
  catalogs: StepPresetCatalogs
): string | undefined {
  const own = LOOKUP_RANK.indexOf(TARGET_SOURCE[target]);
  const above: StepPresetSource[] = [];
  const below: StepPresetSource[] = [];
  LOOKUP_RANK.forEach((source, rank) => {
    if (rank === own) return;
    if (!getDeclaredPreset(catalogs[CATALOG_KEYS[source]], name)) return;
    (rank < own ? above : below).push(source);
  });
  const parts: string[] = [];
  if (above.length > 0) {
    parts.push(
      `${SOURCE_LABELS[above[0]]} already has a preset named '${name}' and takes precedence, so this one stays hidden`
    );
  }
  if (below.length > 0) {
    parts.push(
      `this will hide the preset named '${name}' in ${SOURCE_LABELS[below[0]]}`
    );
  }
  if (parts.length === 0) return undefined;
  const text = parts.join("; ");
  return text.charAt(0).toUpperCase() + text.slice(1) + ".";
}

/** A first guess at a preset name from the step's own name. */
export function suggestStepPresetName(step: WorkflowStep): string {
  const raw = (step as { name?: unknown }).name;
  if (typeof raw !== "string") return "";
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return /^[a-z]/.test(slug) ? slug : "";
}

/**
 * The names a step's text holds that can be declared as params. A script step's
 * params become env entries, so only env-safe names are offered for it.
 */
export function paramCandidates(step: WorkflowStep): string[] {
  const names = findPlaceholderCandidates(step);
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.SCRIPT:
      return names.filter((name) => CONDITION_PRESET_PARAM_PATTERN.test(name));
    case STEP_TYPES.PROMPT:
    case STEP_TYPES.WORKFLOW:
      return names;
    default:
      return assertNever(stepType);
  }
}

/** True for a sub-workflow step that names its workflow by a relative path. */
export function hasRelativeWorkflowPath(step: WorkflowStep): boolean {
  if (getStepType(step) !== STEP_TYPES.WORKFLOW) return false;
  const ref = (step as { workflow?: unknown }).workflow;
  if (typeof ref !== "string" || ref.trim() === "") return false;
  return !/^(?:[\\/]|~|[A-Za-z]:[\\/]|[A-Za-z][A-Za-z0-9+.-]*:\/\/)/.test(ref);
}

export interface StepPresetParamForm {
  description: string;
  default: string;
}

export interface StepPresetSaveForm {
  description: string;
  /** Declared params, by name; a name absent here stays literal text. */
  params: Readonly<Record<string, StepPresetParamForm>>;
  /** Whether agents may queue it (`mcp: false` is written only when off). */
  mcp: boolean;
}

/** Build the preset the dialog saves, via the shared `captureStepPreset`. */
export function buildStepPresetFromForm(
  step: WorkflowStep,
  workflowConditions: Readonly<Record<string, ConditionPreset>> | undefined,
  form: StepPresetSaveForm
): StepPreset {
  const params: NonNullable<StepPreset["params"]> = {};
  for (const [name, meta] of Object.entries(form.params)) {
    const description = meta.description.trim();
    params[name] = {
      ...(description ? { description } : {}),
      ...(meta.default !== "" ? { default: meta.default } : {}),
    };
  }
  return captureStepPreset(step, workflowConditions, {
    description: form.description.trim() || undefined,
    params,
    mcp: form.mcp,
  });
}

/** What decides whether a preset can be written to a target. */
export interface StepPresetWriteContext {
  /** The displayed workflow is locked (an external run owns it). */
  workflowReadOnly: boolean;
  globalSettingsReadOnly: boolean;
  /** The workspace layer is the user's own settings file. */
  workspaceLayerSharedWithUser: boolean;
}

/**
 * Why a preset cannot be written to `target`, or undefined when it can. One
 * source for the Save as preset dialog and the preset editor's Save.
 */
export function stepPresetTargetDisabledReason(
  target: StepPresetSaveTarget,
  context: StepPresetWriteContext
): string | undefined {
  if (target === STEP_PRESET_SAVE_TARGETS.WORKFLOW) {
    return context.workflowReadOnly ? "This workflow is read-only." : undefined;
  }
  if (context.globalSettingsReadOnly) return "Settings are read-only.";
  if (
    target === STEP_PRESET_SAVE_TARGETS.WORKSPACE &&
    context.workspaceLayerSharedWithUser
  ) {
    return "No separate workspace settings: ctrlyoke is using your user settings here.";
  }
  return undefined;
}
