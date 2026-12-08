/**
 * Turns an authored inline sub-workflow definition into the flat `PromptFile`
 * that `WorkflowInstance.loadFromMemoryOrThrow` loads, using the same
 * building blocks as a file load (`WorkflowRootNormalization`).
 *
 * Synchronous by design: an inline definition holds no file to resolve. What a
 * file load additionally does asynchronously (checking that a `prompt:` file
 * reference or a nested `workflow:` path exists) stays in `PromptFileParser`;
 * here prompt text is kept verbatim and a nested path stays a string for the
 * child's own launch to resolve.
 *
 * The result is a normalized copy for the child run. It is never stored back
 * into the parent, whose file, run file and MCP view keep the authored nested
 * shape.
 */
import {
  describeInvalidInlineSubWorkflowDefinition,
  getStepType,
  isMultiStepInlineDefinition,
  assertNever,
  type AuthoredInlineWorkflowDefinition,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import { PROMPT_PROPERTIES, STEP_TYPES } from "../types/DashboardConstants";
import {
  adoptLinkedSteps,
  expandStepPresetReferences,
} from "../types/StepPresetLinks";
import { isRecord } from "../utils/JsonTypeGuards";
import type { ResolvedParallelItem } from "./ParallelGroupTopology";
import {
  buildMultiStepPromptFile,
  buildPromptStepFromSource,
  buildScriptStepFromSource,
  buildSubWorkflowStepFromSource,
  isParallelItemSource,
  type FlatPromptFile,
  normalizeQueueItems,
  normalizeWorktreeProperty,
  readParallelItem,
} from "./WorkflowRootNormalization";

/** Root keys a single-step (shorthand) inline definition holds beyond its step. */
const SHORTHAND_ROOT_KEYS = [
  PROMPT_PROPERTIES.WORKTREE,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.USAGE_GUARD,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.STEP_PRESETS,
] as const;

/** Trust belongs to the file the user approved, so an inline root never supplies it. */
const NEVER_CARRIED_ROOT_KEYS: ReadonlySet<string> = new Set([
  PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
]);

export interface NormalizedInlineWorkflow {
  /** The flat definition for `loadFromMemoryOrThrow`. */
  readonly promptFile: FlatPromptFile;
  /**
   * The definition's trimmed root `name`. A shorthand's `name` also stays on
   * its single step, where it labels the step.
   */
  readonly name?: string;
}

/** A file snapshot may retain only an explicitly empty flat topology. */
export function hasEmptyParallelGroups(definition: object): boolean {
  return (
    PROMPT_PROPERTIES.PARALLEL_GROUPS in definition &&
    Array.isArray(definition.parallelGroups) &&
    definition.parallelGroups.length === 0
  );
}

/**
 * Normalize an authored inline definition: a single prompt, script or
 * workflow step (with its `worktree`, `vars` and `maxSteps` as root keys), or
 * a queue with `parallel:` groups, `finalStep` and the workflow-level keys.
 * Does not mutate `definition`. Throws when it is not a valid definition
 * shape or its parallel groups are invalid.
 */
export function normalizeInlineWorkflowDefinition(
  definition: AuthoredInlineWorkflowDefinition,
  options: { fileSnapshot?: boolean } = {}
): NormalizedInlineWorkflow {
  const invalid = describeInvalidInlineSubWorkflowDefinition(definition);
  if (invalid) {
    throw new Error(invalid);
  }
  // The builders copy values by reference; the clone keeps the input out of
  // the child's definition. A reference the read boundary has not expanded
  // (none should reach here) resolves against the definition's own map.
  const source = structuredClone(
    expandStepPresetReferences(definition, { inlineRoot: true })
  ) as Record<string, any>;
  if (isMultiStepInlineDefinition(definition)) {
    const emptyFileTopology =
      options.fileSnapshot && hasEmptyParallelGroups(source);
    if (emptyFileTopology) delete source.parallelGroups;
    const normalized = normalizeQueueDefinition(source);
    if (emptyFileTopology && !normalized.promptFile.parallelGroups)
      normalized.promptFile.parallelGroups = [];
    return normalized;
  }
  return normalizeShorthandDefinition(source);
}

function normalizeQueueDefinition(
  source: Record<string, any>
): NormalizedInlineWorkflow {
  // Flat topology belongs to working files; an authored queue nests `parallel:`.
  if (source.parallelGroups !== undefined) {
    throw new Error(
      "An inline workflow definition cannot declare parallelGroups; use `parallel:` items in steps"
    );
  }
  const items: ResolvedParallelItem[] = [];
  let stepCount = 0;
  for (const item of source.steps ?? []) {
    if (isParallelItemSource(item)) {
      const { members, failFast } = readParallelItem(item, stepCount + 1);
      const parallel = members.map((member) => buildInlineStep(member));
      items.push({ parallel, failFast });
      stepCount += parallel.length;
      continue;
    }
    items.push(buildInlineStep(item));
    stepCount += 1;
  }
  const queue = normalizeQueueItems(source, items);
  const finalStep = source.finalStep
    ? buildInlineStep(source.finalStep)
    : undefined;
  const promptFile = buildMultiStepPromptFile(source, queue, finalStep, {
    exclude: NEVER_CARRIED_ROOT_KEYS,
  });
  return { promptFile, name: promptFile.name };
}

function normalizeShorthandDefinition(
  source: Record<string, any>
): NormalizedInlineWorkflow {
  const promptFile: FlatPromptFile = {
    steps: [buildInlineStep(source)],
  };
  for (const key of SHORTHAND_ROOT_KEYS) {
    const value = source[key];
    if (value === undefined) continue;
    Object.assign(promptFile, {
      [key]:
        key === PROMPT_PROPERTIES.WORKTREE
          ? normalizeWorktreeProperty(value)
          : value,
    });
  }
  // A root linked to a preset resolved against the containing workflow's
  // map, which the child does not have: the child runs it unlinked.
  promptFile.steps = adoptLinkedSteps(promptFile.steps, promptFile);
  const name = typeof source.name === "string" ? source.name.trim() : "";
  return { promptFile, ...(name ? { name } : {}) };
}

/** Build one authored step (queue step, parallel member, final step or shorthand root). */
function buildInlineStep(source: unknown): WorkflowStep {
  if (!isRecord(source)) {
    throw new Error("An inline workflow step must be an object");
  }
  if (isParallelItemSource(source)) {
    throw new Error("A parallel group is only valid as an item of `steps`");
  }
  const stepType = getStepType(source);
  switch (stepType) {
    case STEP_TYPES.SCRIPT:
      if (typeof source.script !== "string" && typeof source.use !== "string") {
        throw new Error("An inline script step needs a script or a preset");
      }
      return buildScriptStepFromSource(source);
    case STEP_TYPES.PROMPT:
      if (typeof source.prompt !== "string") {
        throw new Error("An inline prompt step needs prompt text");
      }
      return buildPromptStepFromSource(source.prompt, source);
    case STEP_TYPES.WORKFLOW: {
      const nested = source.workflow;
      if (typeof nested === "string") {
        if (nested.trim() === "") {
          throw new Error(
            "Sub-workflow step requires a non-empty workflow path"
          );
        }
      } else {
        const nestedInvalid =
          describeInvalidInlineSubWorkflowDefinition(nested);
        if (nestedInvalid) {
          throw new Error(nestedInvalid);
        }
      }
      return buildSubWorkflowStepFromSource(source);
    }
    default:
      return assertNever(stepType);
  }
}
