/**
 * The synchronous half of turning an authored workflow root into a flat
 * `PromptFile`: building steps from their authored objects, copying
 * workflow-level properties, and flattening `parallel:` containers into
 * `steps` plus `parallelGroups` index ranges.
 *
 * `PromptFileParser` (file loads, which also resolve prompt and workflow file
 * references asynchronously) and `InlineWorkflowNormalizer` (inline sub-workflow
 * definitions, which hold no file to resolve) both build on it, so the two
 * paths cannot drift apart.
 */
import {
  EXECUTION_PROPERTY_KEYS,
  type ExecutionProperties,
  type ParallelGroupDefinition,
  type PromptFile,
  type PromptStep,
  type AuthoredScriptStep,
  type PresetLink,
  type StepDisplayProperties,
  type StepPresetLinkProperty,
  type SubWorkflowStep,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  PROMPT_PROPERTIES,
  SCRIPT_STEP_COPY_FIELDS,
  STEP_TYPES,
  SUB_WORKFLOW_STEP_COPY_FIELDS,
  WORKFLOW_PROPERTY_KEYS,
  WORKTREE_MODES,
} from "../types/DashboardConstants";
import { isRecord } from "../utils/JsonTypeGuards";
import {
  flattenParallelItems,
  getParallelSiblingReferenceIssues,
  normalizeParallelGroupTopology,
  ParallelSiblingReferenceError,
  type ResolvedParallelItem,
} from "./ParallelGroupTopology";

/** The root properties sibling references inside a parallel group are checked against. */
export type ParallelValidationProperties = Pick<
  PromptFile,
  "priorContext" | "sessionId" | "maxSteps"
>;

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function copyStepDisplayProperties(
  source: Record<string, unknown>,
  step: StepDisplayProperties
): void {
  if (source.name !== undefined) step.name = source.name as string;
  if (source.enabled !== undefined) step.enabled = source.enabled as boolean;
  if (source.color !== undefined) step.color = source.color as string;
}

/**
 * Keep the marker of a step expanded from a step preset reference: the write
 * boundary needs it to write the step back as the reference.
 */
export function copyPresetLink(
  source: Record<string, unknown>,
  step: StepPresetLinkProperty
): void {
  if (source.presetLink !== undefined) {
    step.presetLink = source.presetLink as PresetLink;
  }
}

/** Copy every schema-backed execution property while preserving null values. */
export function copyExecutionProperties(
  source: Record<string, unknown>,
  target: ExecutionProperties
): void {
  for (const key of EXECUTION_PROPERTY_KEYS) {
    const value = source[key];
    if (value !== undefined) {
      Object.assign(target, { [key]: value });
    }
  }
}

/** Build a ScriptStep from its authored object, keeping only defined properties. */
export function buildScriptStepFromSource(
  source: Record<string, any>
): AuthoredScriptStep {
  // A `use` reference carries no script of its own.
  const step = (
    typeof source.use === "string" && source.script === undefined
      ? { type: STEP_TYPES.SCRIPT, use: source.use }
      : { type: STEP_TYPES.SCRIPT, script: source.script }
  ) as AuthoredScriptStep;
  copyStepDisplayProperties(source, step);
  for (const field of SCRIPT_STEP_COPY_FIELDS) {
    if (source[field] !== undefined) {
      Object.assign(step, { [field]: source[field] });
    }
  }
  copyPresetLink(source, step);
  return step;
}

/**
 * Build a PromptStep with only explicitly set properties.
 * @param promptText The authored prompt text, retained verbatim
 */
export function buildPromptStepFromSource(
  promptText: string,
  source: Record<string, any>
): PromptStep {
  const promptStep: PromptStep = { prompt: promptText };
  if (source.type !== undefined) promptStep.type = source.type;
  copyStepDisplayProperties(source, promptStep);
  copyExecutionProperties(source, promptStep);
  copyPresetLink(source, promptStep);
  return promptStep;
}

/**
 * Build a sub-workflow step from its authored object. The caller has already
 * validated `workflow` (and, for a file path, resolved it).
 */
export function buildSubWorkflowStepFromSource(
  source: Record<string, unknown>
): SubWorkflowStep {
  const step = {
    type: STEP_TYPES.WORKFLOW,
    workflow: source.workflow,
  } as SubWorkflowStep;
  for (const key of SUB_WORKFLOW_STEP_COPY_FIELDS) {
    const value = source[key];
    if (value !== undefined) Object.assign(step, { [key]: value });
  }
  // Run-only content must survive normalization, but never join the authored copy list.
  if (source.resolvedWorkflow !== undefined) {
    step.resolvedWorkflow =
      source.resolvedWorkflow as SubWorkflowStep["resolvedWorkflow"];
  }
  if (source._runtime !== undefined) {
    step._runtime = source._runtime as SubWorkflowStep["_runtime"];
  }
  copyPresetLink(source, step);
  return step;
}

/** `worktree: true` is shorthand for a managed worktree. */
export function normalizeWorktreeProperty<T>(value: T): T | { mode: string } {
  return value === true ? { mode: WORKTREE_MODES.MANAGED } : value;
}

/**
 * Copy workflow-level properties from an authored root onto a PromptFile.
 * @param options.exclude Root keys never carried over (an inline definition
 *   never supplies `trustedExternalRoots`).
 */
export function copyWorkflowLevelProperties(
  source: Record<string, any>,
  promptFile: PromptFile,
  options?: { readonly exclude?: ReadonlySet<string> }
): void {
  const exclude = options?.exclude;
  const copy = (key: string, value: unknown): void => {
    if (value !== undefined && !exclude?.has(key)) {
      Object.assign(promptFile, { [key]: value });
    }
  };
  for (const key of WORKFLOW_PROPERTY_KEYS) {
    const value = source[key];
    copy(
      key,
      key === PROMPT_PROPERTIES.WORKTREE
        ? normalizeWorktreeProperty(value)
        : value
    );
  }
  copy("_templateMeta", source._templateMeta);
  copy(PROMPT_PROPERTIES.VARS, source.vars);
  copy(PROMPT_PROPERTIES.CONDITIONS, source.conditions);
  copy(PROMPT_PROPERTIES.WORKTREE_PRESETS, source.worktreePresets);
  copy(PROMPT_PROPERTIES.STEP_PRESETS, source.stepPresets);
}

/** True for an authored `parallel:` container (an own `parallel` key). */
export function isParallelItemSource(item: unknown): item is Record<
  string,
  unknown
> & {
  [PROMPT_PROPERTIES.PARALLEL]: unknown;
} {
  return isRecord(item) && hasOwn(item, PROMPT_PROPERTIES.PARALLEL);
}

/** The members and `failFast` of an authored `parallel:` container. */
export function readParallelItem(
  item: Record<string, unknown>,
  stepNumber: number
): { members: Record<string, any>[]; failFast?: boolean } {
  const failFast = item.failFast;
  if (failFast !== undefined && typeof failFast !== "boolean") {
    throw new Error(`Step ${stepNumber}: parallel failFast must be a boolean`);
  }
  const members = item[PROMPT_PROPERTIES.PARALLEL];
  if (!Array.isArray(members)) {
    throw new Error(`Step ${stepNumber}: parallel must be an array`);
  }
  return { members, failFast };
}

/** A normalized definition always carries its (possibly empty) step list. */
export type FlatPromptFile = PromptFile & { steps: WorkflowStep[] };

/** A queue flattened to steps plus the index ranges of its parallel groups. */
export interface NormalizedQueue {
  readonly steps: WorkflowStep[];
  /** Present only when the authored queue declared parallel groups. */
  readonly parallelGroups?: ParallelGroupDefinition[];
}

/**
 * Flatten resolved queue items. `root.parallelGroups` (a flat working file) and
 * authored `parallel:` items are mutually exclusive, so with the former the
 * flattening is the identity over a flat array. Throws when a group's sibling
 * references are invalid.
 */
export function normalizeQueueItems(
  root: ParallelValidationProperties & {
    parallelGroups?: ParallelGroupDefinition[];
  },
  items: readonly ResolvedParallelItem[]
): NormalizedQueue {
  const hasAuthoredParallelGroups = items.some(
    (item) => typeof item === "object" && item !== null && "parallel" in item
  );
  const hasParallelGroups =
    hasAuthoredParallelGroups || root.parallelGroups !== undefined;
  // Flatten first so both branches agree on step order.
  const flattened = flattenParallelItems(items);
  const topology =
    root.parallelGroups !== undefined
      ? normalizeParallelGroupTopology({
          steps: flattened.topology.steps,
          parallelGroups: root.parallelGroups,
        })
      : flattened.topology;
  if (hasParallelGroups) {
    const issues = getParallelSiblingReferenceIssues(
      topology.steps,
      topology.parallelGroups,
      root
    );
    if (issues.length > 0) throw new ParallelSiblingReferenceError(issues);
  }
  return hasParallelGroups
    ? { steps: topology.steps, parallelGroups: topology.parallelGroups }
    : { steps: topology.steps };
}

/**
 * Assemble the multi-step PromptFile: queue, workflow `name` (only this form
 * has one; in a single-step root `name` belongs to the step), final step and
 * workflow-level properties.
 */
export function buildMultiStepPromptFile(
  root: Record<string, any>,
  queue: NormalizedQueue,
  finalStep: WorkflowStep | undefined,
  options?: { readonly exclude?: ReadonlySet<string> }
): FlatPromptFile {
  const promptFile: FlatPromptFile = { steps: queue.steps };
  const workflowName = typeof root.name === "string" ? root.name.trim() : "";
  if (workflowName) {
    promptFile.name = workflowName;
  }
  if (queue.parallelGroups) {
    promptFile.parallelGroups = queue.parallelGroups;
  }
  if (finalStep) {
    promptFile.finalStep = finalStep;
  }
  copyWorkflowLevelProperties(root, promptFile, options);
  return promptFile;
}
