import {
  applyInlineIdentities,
  readInlineIdentities,
  withInlineDefinitionIdentities,
} from "../core/InlineIdentity";
import { normalizeInlineWorkflowDefinition } from "../core/InlineWorkflowNormalizer";
import {
  EXECUTION_PROPERTY_KEYS,
  isPriorContextRunSource,
  type AuthoredInlineWorkflowDefinition,
  type EndCondition,
  type ExecutionProperties,
  type PreCondition,
  type PromptFile,
  type SubWorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  CONDITION_USE_SITES,
  PROMPT_PROPERTIES,
} from "../types/DashboardConstants";
import { resolveInheritedCondition } from "../types/ExecutionPropertyResolver";
import {
  isWorktreePresetReference,
  resolveWorktreePreset,
  WorktreePresetUnresolvedError,
} from "../types/WorktreePresetResolver";
import { ConfigurationUtils } from "./ConfigurationUtils";
import {
  VarSubstitutionValidationError,
  VarSubstitutor,
} from "./VarSubstitutor";
import { VAR_SUBSTITUTION_PHASES } from "./VarSubstitutionPolicy";
import { formatFinalPassPhrase } from "./FinalStepLabels";
import { RunStartView } from "./RunStartView";
import { classifySubWorkflowWorktree } from "./WorktreeConfigShape";
import type { SubWorkflowWorktreePlan } from "../types/SubWorkflowTypes";

/**
 * Workflow-level execution properties a parent's root never hands to an inline
 * child, because each one addresses the parent run rather than the child's:
 *
 * - `sessionId`: a number or `finalStep` selects a session of the parent run,
 *   and an exact CLI session ID would resume the parent's conversation in what
 *   is meant to be a fresh run.
 * - `resumeSession`: the inline step is the first step of a new run, so there
 *   is no earlier step of the child to resume; inheriting it would only carry
 *   the parent's intent across the boundary.
 * - `priorContext`: `all`, `previous`, `{ previous: N }`, numeric arrays and
 *   the final-step keywords select earlier steps of the parent run. Only the
 *   run-address form (`{ workflow, run }`) means the same thing in the child,
 *   so it is the one form that is inherited.
 */
const RUN_SCOPED_EXECUTION_KEYS = new Set<keyof ExecutionProperties>([
  PROMPT_PROPERTIES.SESSION_ID,
  PROMPT_PROPERTIES.RESUME_SESSION,
  PROMPT_PROPERTIES.PRIOR_CONTEXT,
]);

/** Execution properties an inline child inherits from its parent's root. */
export const INLINE_INHERITED_EXECUTION_KEYS = EXECUTION_PROPERTY_KEYS.filter(
  (key) => !RUN_SCOPED_EXECUTION_KEYS.has(key)
);

/**
 * The dispatch-substituted `name` an inline child is named from (pass it to
 * {@link materializeInlineSubWorkflow}). When the step does not substitute,
 * the authored `{{…}}` text is never a name: the empty string makes the
 * child take the default label, as a name that substitutes to nothing does.
 * (The executor substitutes the whole step before launching and fails it on
 * the same error, so this fallback only guards callers that name first.)
 */
export function substituteInlineStepName(
  step: SubWorkflowStep,
  vars: Readonly<Record<string, string>>,
  viewIndex: number
): string | undefined {
  try {
    return VarSubstitutor.substituteStepView(
      step,
      vars,
      VAR_SUBSTITUTION_PHASES.DISPATCH,
      viewIndex
    ).name;
  } catch (error) {
    if (!(error instanceof VarSubstitutionValidationError)) throw error;
    return "";
  }
}

/** Where the inline step sits in the parent, for its default lineage name. */
export interface InlineSubWorkflowPosition {
  /** Lineage name used when the step has no `name`, e.g. "step 2". */
  readonly label: string;
}

/**
 * The position of a queue step (0-based `stepIndex`) or of a `finalStep`
 * pass (1-based `passNumber`), shared by the launch and the execution
 * preview so both name the child the same way.
 */
export function getInlineSubWorkflowPosition(
  at:
    | { readonly isFinalStep: false; readonly stepIndex: number }
    | { readonly isFinalStep: true; readonly passNumber: number }
): InlineSubWorkflowPosition {
  return {
    label: at.isFinalStep
      ? formatFinalPassPhrase(at.passNumber)
      : `step ${at.stepIndex + 1}`,
  };
}

/**
 * Build the self-contained child-run definition for an inline workflow step,
 * from the normalized inline definition (any form: a single-step shorthand, a
 * queue with parallel groups, or a final-step-only definition).
 *
 * Effective layers, highest first: the inline step's own keys (they stay on
 * the child's steps), the inline definition's root keys, the parent's root
 * (`INLINE_INHERITED_EXECUTION_KEYS`), then settings defaults at resolution.
 *
 * `parent` must be the parent's authored definition, not its run-start
 * resolved copy: the child substitutes its own fields, so materializing from
 * resolved values would substitute them twice.
 *
 * Variables (I1): the child's vars are the parent's AUTHORED vars overlaid by
 * the inline `vars`, then `hostOverrides` on top. `effectiveVars` only
 * substitutes names. A host that has already merged its overrides into the
 * parent's file (the CLI's `--var`) re-applies them to the child in
 * `WorkflowInstance.loadFromMemoryOrThrow` (`prepareParsedWorkflow`), so an
 * inline default never beats them. That also makes depth 2 right with no
 * extra input: the depth-1 child's root already holds parent ⊕ inline ⊕
 * host, so `parent.vars` at the next level is the authored-plus-host view.
 * A caller whose overrides are not in `parent.vars` (a preview's requested
 * variables) passes them as `hostOverrides`.
 *
 * Not inherited from the parent's root: run-scoped keys (`RUN_SCOPED_EXECUTION_KEYS`,
 * except the `{ workflow, run }` form), `worktree` (omitted means the
 * child runs in the parent's execution checkout, which is distinct from an
 * explicit value, `false` included), and `trustedExternalRoots`, which is
 * always the parent's effective set. `conditions` and `worktreePresets` are
 * the inline definition's own catalogs.
 *
 * A root `worktree: { use }` in the inline definition resolves against the
 * PARENT's `worktreePresets` ({@link resolveInlineChildWorktree}), and the
 * child gets the resolved copy. Throws `WorktreePresetUnresolvedError` when
 * the parent does not define the name: a launch fails the step on it, and a
 * preview reports it.
 */
export function materializeInlineSubWorkflow(
  parent: PromptFile,
  effectiveVars: Readonly<Record<string, string>>,
  step: SubWorkflowStep,
  position: InlineSubWorkflowPosition,
  parentName?: string,
  substitutedStepName?: string,
  hostOverrides: Readonly<Record<string, string>> = {}
): { definition: PromptFile; displayName: string } {
  if (typeof step.workflow === "string") {
    throw new Error("Cannot materialize a file-backed sub-workflow");
  }
  // The child's step and group ids are the body's own, so they match what a
  // projection of the same body calls them, however many times it is built.
  // A body not yet written with ids gets the ones a run-file write would give.
  const inline = withInlineDefinitionIdentities(
    step.workflow as AuthoredInlineWorkflowDefinition
  );
  const { promptFile: flat, name: inlineDefinitionName } =
    normalizeInlineWorkflowDefinition(inline);
  const normalized = applyInlineIdentities(flat, readInlineIdentities(inline));
  const definition = resolveInlineChildWorktree(
    parent,
    layerInlineRoot(parent, normalized, hostOverrides)
  );

  const workflowName = parentName?.trim() || parent.name?.trim() || "Workflow";
  // `steps[].name` substitutes at dispatch, so the caller passes the step's
  // dispatch-substituted name. A name that substitutes to nothing falls back
  // to the default label, never to the authored `{{…}}` text.
  const stepName =
    substitutedStepName !== undefined ? substitutedStepName : step.name;
  const inlineName = inlineDefinitionName
    ? substituteInlineStepName(
        { ...step, name: inlineDefinitionName },
        effectiveVars,
        0
      )
    : undefined;
  const displayName =
    stepName?.trim() ||
    inlineName?.trim() ||
    `${workflowName} · ${position.label}`;
  definition.name = displayName;
  return { definition, displayName };
}

function isConditionSite(
  key: string
): key is
  | typeof CONDITION_USE_SITES.END_CONDITION
  | typeof CONDITION_USE_SITES.PRE_CONDITION {
  return (
    key === CONDITION_USE_SITES.END_CONDITION ||
    key === CONDITION_USE_SITES.PRE_CONDITION
  );
}

/**
 * Decision 4 of WORKTREE_PRESETS_UX_PLAN.md: an inline child's root
 * `worktree` reference resolves against the catalog of the workflow that
 * contains the inline definition (`parent`), never the child's own, because
 * the parent creates the child's worktree before the child exists. The child
 * gets the resolved copy; the parent's file keeps the reference. Throws
 * `WorktreePresetUnresolvedError` when `parent` does not define the name.
 */
export function resolveInlineChildWorktree(
  parent: Pick<PromptFile, "worktreePresets">,
  definition: PromptFile
): PromptFile {
  if (!isWorktreePresetReference(definition.worktree)) return definition;
  const result = resolveWorktreePreset(
    parent.worktreePresets,
    definition.worktree
  );
  if (!result.resolved) {
    throw new WorktreePresetUnresolvedError(definition.worktree);
  }
  return { ...definition, worktree: result.value };
}

/**
 * The top-level root as an inline child inherits from it: its authored keys
 * only. A key the working file names in `_runtime.settingsDefaultedKeys` was
 * backfilled from settings, so the child gets it from settings too, never
 * "from the parent".
 */
export function authoredWorkingRoot(definition: PromptFile): PromptFile {
  const root = { ...definition } as Record<string, unknown>;
  const runtime = root[PROMPT_PROPERTIES.RUNTIME] as
    { settingsDefaultedKeys?: readonly string[] } | undefined;
  for (const key of runtime?.settingsDefaultedKeys ?? []) delete root[key];
  delete root[PROMPT_PROPERTIES.RUNTIME];
  return root as PromptFile;
}

/**
 * The root a parent hands its inline children: {@link authoredWorkingRoot}
 * plus its EFFECTIVE `worktreePresets`. A child's root `worktree: { use }`
 * resolves against the catalog of the workflow that contains it (decision 4 of
 * `WORKTREE_PRESETS_UX_PLAN.md`), and a catalog settings seeded into the
 * working root is as much the parent's as an authored one: stripping it would
 * leave a seeded preset dangling in every inline child.
 */
export function inlineParentRoot(workingRoot: PromptFile): PromptFile {
  const parent = authoredWorkingRoot(workingRoot);
  if (workingRoot.worktreePresets !== undefined) {
    parent.worktreePresets = workingRoot.worktreePresets;
  }
  return parent;
}

/**
 * The part of a parent root a child launch reads: its inheritable execution
 * keys, a run-form `priorContext`, `trustedExternalRoots`, `maxSteps` and
 * `vars` ({@link layerInlineRoot}), and the `worktreePresets` a child's
 * worktree reference resolves against ({@link resolveInlineChildWorktree}).
 * Building a child over it gives exactly what building over the whole parent
 * gives, so a joined child's launch record (`ChildDefinitionInputs.inherited`)
 * holds only this.
 */
export function inheritedParentRootOf(workingRoot: PromptFile): PromptFile {
  const inherited: Record<string, unknown> = {};
  // A child inherits the parent's authored root (Q11): a key settings
  // backfilled into the working root comes from settings again, at the
  // child's own load. This is the one place a launch (and so its record)
  // takes the root, as projection, preview and Test run do.
  const parent = inlineParentRoot(workingRoot);
  const parentRoot = parent as Record<string, unknown>;
  for (const key of INLINE_INHERITED_EXECUTION_KEYS) {
    if (parentRoot[key] !== undefined) inherited[key] = parentRoot[key];
  }
  if (isPriorContextRunSource(parent.priorContext))
    inherited.priorContext = parent.priorContext;
  if (parent.trustedExternalRoots !== undefined)
    inherited.trustedExternalRoots = parent.trustedExternalRoots;
  if (parent.maxSteps !== undefined) inherited.maxSteps = parent.maxSteps;
  if (parent.vars !== undefined) inherited.vars = parent.vars;
  if (parent.worktreePresets !== undefined)
    inherited.worktreePresets = parent.worktreePresets;
  return structuredClone(inherited) as PromptFile;
}

/** Apply one inline inheritance boundary without changing either input. */
export function layerInlineRoot(
  parent: PromptFile,
  child: PromptFile,
  hostOverrides: Readonly<Record<string, string>> = {}
): PromptFile {
  const definition: PromptFile = { ...child };
  const childRoot = definition as Record<string, unknown>;
  const parentRoot = parent as Record<string, unknown>;
  for (const key of INLINE_INHERITED_EXECUTION_KEYS) {
    if (childRoot[key] === undefined && parentRoot[key] !== undefined) {
      childRoot[key] = isConditionSite(key)
        ? // A reference is written in the parent, so the parent's
          // `conditions` resolve it; the child gets the condition, never a
          // name to look up in its own map.
          resolveInheritedCondition(
            parent,
            parentRoot[key] as EndCondition | PreCondition | null,
            key,
            ConfigurationUtils.getDefaultMaxRetries()
          )
        : parentRoot[key];
    }
  }
  if (
    definition.priorContext === undefined &&
    isPriorContextRunSource(parent.priorContext)
  ) {
    definition.priorContext = parent.priorContext;
  }
  delete definition.trustedExternalRoots;
  if (parent.trustedExternalRoots !== undefined) {
    definition.trustedExternalRoots =
      parent.trustedExternalRoots === null
        ? null
        : [...parent.trustedExternalRoots];
  }
  if (definition.maxSteps === undefined && parent.maxSteps !== undefined) {
    definition.maxSteps = parent.maxSteps;
  }
  definition.vars = {
    ...(parent.vars ?? {}),
    ...(definition.vars ?? {}),
    ...hostOverrides,
  };
  return definition;
}

/**
 * Where a materialized inline child runs, from its run-start-resolved
 * `worktree`: the one value preflight, preview and launch all classify.
 * `ownsCheckout` is false when the definition omits `worktree` (D4a: the
 * child runs in the parent's execution checkout, not `defaults.worktree`),
 * which an explicit `false` is not.
 */
export function classifyInlineChildWorktree(definition: PromptFile): {
  readonly ownsCheckout: boolean;
  readonly plan: SubWorkflowWorktreePlan;
} {
  const { worktree } = RunStartView.resolve(definition, false).workflow;
  return {
    ownsCheckout: Object.prototype.hasOwnProperty.call(definition, "worktree"),
    plan: classifySubWorkflowWorktree(worktree),
  };
}
