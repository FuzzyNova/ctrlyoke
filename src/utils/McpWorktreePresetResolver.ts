import {
  assertNever,
  getStepType,
  isPromptStep,
  isMultiStepInlineDefinition,
  type PromptStep,
  type WorktreePreset,
  type SubWorkflowStep,
  type WorkflowStep,
  type WorkingFile,
} from "../types/CtrlYokeTypes";
import {
  PROMPT_PROPERTIES,
  STEP_TYPES,
  WORKTREE_MODES,
} from "../types/DashboardConstants";
import {
  MCP_EDIT_STEP_TOOL_NAME,
  MCP_WORKFLOW_STATUS_TOOL_NAME,
  type McpWorktreePresetSummary,
  type McpWorktreePresetUse,
} from "./McpToolDefinitions";
import { isLinkedStep } from "../types/StepPresetLinks";
import { isWorktreePresetReference } from "../types/WorktreePresetResolver";
import {
  agentVisiblePresets,
  formatDeclaredPresetList,
  getDeclaredPreset,
} from "./McpNamedPresets";
import {
  promptFirstLinePreview,
  STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS,
} from "./TextUtils";

/** Refusal for a `worktree` reference on a workflow that declares no presets. */
export const MCP_NO_WORKTREE_PRESETS_MESSAGE =
  "This workflow defines no worktree presets available to agents, so steps can't be queued in their own worktree";

/**
 * What `edit_step` can edit, appended to its refusal of a workflow step that
 * is not a lane (see {@link agentLaneParts}).
 */
export const MCP_EDIT_STEP_LANE_GUIDANCE = `${MCP_EDIT_STEP_TOOL_NAME} edits prompt steps and lanes: a workflow step wrapping a single-step inline prompt definition whose only workflow-level setting is a managed or named worktree, with no onFail. A file reference, an inline script, a multi-step inline workflow, an inline definition that also declares vars, worktreePresets, conditions or maxSteps, a child with onFail and a child without a managed or named worktree cannot be edited here.`;

function hasWorktreePresets(workingFile: WorkingFile): boolean {
  return (
    Object.keys(agentVisiblePresets(workingFile.worktreePresets)).length > 0
  );
}

/**
 * Describe every worktree preset the workflow declares, in declaration order.
 * An empty list tells the caller lanes are unavailable.
 */
export function summarizeMcpWorktreePresets(
  workingFile: WorkingFile
): McpWorktreePresetSummary[] {
  return Object.entries(agentVisiblePresets(workingFile.worktreePresets)).map(
    ([name, preset]) => ({
      name,
      mode: preset.mode,
      ...(preset.mode === WORKTREE_MODES.NAMED
        ? { branch: preset.branch }
        : {}),
      merge: preset.mode === WORKTREE_MODES.MANAGED && preset.merge === true,
      setup: promptFirstLinePreview(
        preset.setup ?? "",
        STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS
      ),
    })
  );
}

/**
 * Resolve an MCP worktree preset reference into a copy of the declared
 * preset. The copy is by value, so later edits to the preset never change a
 * lane that was already queued.
 */
export function materializeMcpWorktreePreset(
  workingFile: WorkingFile,
  reference: McpWorktreePresetUse
): WorktreePreset {
  if (!hasWorktreePresets(workingFile)) {
    throw new Error(`worktree: ${MCP_NO_WORKTREE_PRESETS_MESSAGE}.`);
  }
  const preset = getDeclaredPreset(
    agentVisiblePresets(workingFile.worktreePresets),
    reference.use
  );
  if (!preset) {
    throw new Error(
      `worktree: unknown worktree preset '${reference.use}'. Available presets: ${formatDeclaredPresetList(agentVisiblePresets(workingFile.worktreePresets))}. ${MCP_WORKFLOW_STATUS_TOOL_NAME} lists each preset under metadata.worktreePresets.`
    );
  }
  const { mcp: _mcp, ...worktree } = structuredClone(preset);
  return worktree;
}

/**
 * Fields a lane keeps on its `type: workflow` wrapper rather than inside its
 * inline prompt step: the display fields, which name and show the child, and
 * the queue slot's runtime.
 */
const LANE_WRAPPER_FIELDS = ["name", "enabled", "color", "_runtime"] as const;

/**
 * Wrap a materialized prompt step into a lane: a `type: workflow` step whose
 * inline definition is the prompt step plus the preset's worktree (D13/D14).
 * The display fields and runtime move to the wrapper; the name also names the
 * child run.
 */
export function wrapPromptStepAsLane(
  step: PromptStep,
  worktree: WorktreePreset
): SubWorkflowStep {
  const { name, enabled, color, _runtime, ...promptFields } = step;
  return {
    type: STEP_TYPES.WORKFLOW,
    ...(name === undefined ? {} : { name }),
    ...(enabled === undefined ? {} : { enabled }),
    ...(color === undefined ? {} : { color }),
    workflow: { ...promptFields, worktree },
    ...(_runtime === undefined ? {} : { _runtime }),
  } as SubWorkflowStep;
}

/** A lane as `wrapPromptStepAsLane` builds it, taken apart again. */
export interface AgentLaneParts {
  /** The lane as a plain prompt step, display fields and runtime included. */
  readonly promptStep: PromptStep;
  /** The lane's by-value preset copy. */
  readonly worktree: WorktreePreset;
}

/**
 * Workflow-level keys besides `worktree` that an inline definition's root may
 * carry. A definition that declares any of them is a workflow of its own, not
 * a lane, and rebuilding it from a prompt step would silently drop them.
 */
const NON_LANE_INLINE_KEYS = [
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.STEP_PRESETS,
  PROMPT_PROPERTIES.USAGE_GUARD,
] as const;

/**
 * The prompt fields and worktree of an inline definition with a
 * lane's shape: a single-step prompt root whose only workflow-only key is a
 * managed or named `worktree`. Anything else (a file reference, a multi-step queue, a
 * script, a `false` worktree, none, or any other workflow-only key)
 * is not a lane.
 */
function inlineLaneParts(inline: SubWorkflowStep["workflow"]):
  | {
      promptFields: Omit<PromptStep, "_runtime">;
      worktree: WorktreePreset;
    }
  | undefined {
  if (
    typeof inline === "string" ||
    isMultiStepInlineDefinition(inline) ||
    !isPromptStep(inline) ||
    NON_LANE_INLINE_KEYS.some((key) => key in inline)
  ) {
    return undefined;
  }
  const { worktree, ...promptFields } = inline;
  if (
    worktree === undefined ||
    typeof worktree !== "object" ||
    isWorktreePresetReference(worktree) ||
    (worktree.mode !== WORKTREE_MODES.MANAGED &&
      worktree.mode !== WORKTREE_MODES.NAMED)
  ) {
    return undefined;
  }
  return { promptFields, worktree: worktree as WorktreePreset };
}

/**
 * Take apart a step that has exactly the shape `wrapPromptStepAsLane` builds:
 * a `type: workflow` wrapper holding only display fields and runtime, around
 * an inline lane definition (see {@link inlineLaneParts}) with no name of its
 * own. A linked root (`{ preset, params, worktree }`) is accepted too. Any other workflow step (a file reference, an inline script or
 * multi-step definition, `onFail`, a definition that declares `vars`,
 * `worktreePresets`, `conditions` or `maxSteps`, a `false` worktree,
 * or none) is not an agent lane, and MCP cannot edit it.
 */
export function agentLaneParts(step: WorkflowStep): AgentLaneParts | undefined {
  if (getStepType(step) !== STEP_TYPES.WORKFLOW) return undefined;
  const wrapper = step as SubWorkflowStep;
  const wrapperFields = new Set<string>([
    "type",
    "workflow",
    ...LANE_WRAPPER_FIELDS,
  ]);
  if (Object.keys(wrapper).some((key) => !wrapperFields.has(key))) {
    return undefined;
  }
  const inline = inlineLaneParts(wrapper.workflow);
  if (!inline) return undefined;
  // A linked root (a `{ preset, params, worktree }` reference, expanded) gets
  // its `name` from the preset; the wrapper's own name wins for the lane. An
  // authored name inside an ordinary root is not a lane.
  const linkedRoot = isLinkedStep(inline.promptFields);
  const { name: inheritedName, ...rootFields } = inline.promptFields;
  if (!linkedRoot && inheritedName !== undefined) return undefined;
  const { name: wrapperName, enabled, color, _runtime } = wrapper;
  const name = wrapperName ?? (linkedRoot ? inheritedName : undefined);
  return {
    promptStep: {
      ...(name === undefined ? {} : { name }),
      ...(enabled === undefined ? {} : { enabled }),
      ...(color === undefined ? {} : { color }),
      ...rootFields,
      ...(_runtime === undefined ? {} : { _runtime }),
    } as PromptStep,
    worktree: inline.worktree,
  };
}

/**
 * The prompt step a queued step runs: the step itself, or the inline prompt
 * step of a lane. Its execution properties resolve against the same workflow
 * defaults either way, because an inline child inherits the parent's root.
 * Any other workflow step has none.
 */
export function laneOrPromptStep(step: WorkflowStep): PromptStep | undefined {
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.PROMPT:
      return step as PromptStep;
    case STEP_TYPES.SCRIPT:
      return undefined;
    case STEP_TYPES.WORKFLOW:
      return inlineLaneParts((step as SubWorkflowStep).workflow)
        ?.promptFields as PromptStep | undefined;
    default:
      return assertNever(stepType);
  }
}
