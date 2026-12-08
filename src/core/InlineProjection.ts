import { carryEditedWorkflow } from "./ResolvedWorkflowSnapshot";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../types/SubWorkflowTypes";
import {
  isMultiStepInlineDefinition,
  type AuthoredInlineWorkflowDefinition,
  type InlinePath,
  type ParallelGroupDefinition,
  type PromptFile,
  type ResolvedWorkflowDefinition,
  type ResolvedWorkflowSnapshot,
  type SubWorkflowStep,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  INLINE_ID_FORMAT,
  PROMPT_PROPERTIES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
} from "../types/DashboardConstants";
import { stripInlineDefinitionRuntime } from "../utils/InlineWorkflowDefinitionWalker";
import {
  readInlineGroupId,
  readInlineIdentities,
  withInlineIdentities,
  reduceInlineRuntimeToIdentities,
  retainOwnLevelIdentities,
  withInlineLevelIdentities,
} from "./InlineIdentity";
import { withPositionalStepIds } from "./StepIdentity";
import { hasEmptyParallelGroups } from "./InlineWorkflowNormalizer";
import {
  PRESETS_PATCH_ACTIONS,
  type PresetsPatch,
} from "../types/PresetsPatch";
import { mergePresetsPatch } from "../utils/PresetsPatch";

const SHORTHAND_ROOT_KEYS = [
  PROMPT_PROPERTIES.WORKTREE,
  PROMPT_PROPERTIES.VARS,
  PROMPT_PROPERTIES.MAX_STEPS,
  PROMPT_PROPERTIES.USAGE_GUARD,
  PROMPT_PROPERTIES.CONDITIONS,
  PROMPT_PROPERTIES.WORKTREE_PRESETS,
  PROMPT_PROPERTIES.STEP_PRESETS,
] as const;

/** Flatten authored topology without applying execution defaults or changing authored values. */
export function projectInlineDefinition(
  authored: AuthoredInlineWorkflowDefinition
): PromptFile {
  // A body written before ids were stored (or one edited since) gets the ids
  // a run-file write would give it, so a projection never disagrees with the
  // file about what a step or group is called.
  const source = structuredClone(withInlineLevelIdentities(authored)) as Record<
    string,
    any
  >;
  if (!isMultiStepInlineDefinition(authored)) {
    const step = { ...source };
    const root: Record<string, unknown> = {};
    for (const key of SHORTHAND_ROOT_KEYS) {
      if (key in step) {
        root[key] = step[key];
        delete step[key];
      }
    }
    return withPositionalStepIds({ ...root, steps: [step as WorkflowStep] });
  }
  const steps: WorkflowStep[] = [];
  const parallelGroups: ParallelGroupDefinition[] = [];
  for (const item of source.steps ?? []) {
    if (Array.isArray(item.parallel)) {
      const startIndex = steps.length;
      steps.push(...item.parallel);
      parallelGroups.push({
        id:
          readInlineGroupId(item) ??
          `${INLINE_ID_FORMAT.GROUP_PREFIX}${parallelGroups.length + 1}`,
        startIndex,
        endIndex: steps.length - 1,
        failFast: item.failFast ?? true,
      });
    } else steps.push(item);
  }
  const projection: PromptFile = { ...source, steps };
  if (parallelGroups.length) projection.parallelGroups = parallelGroups;
  return withPositionalStepIds(projection as PromptFile);
}

/** Restore authored topology and remove runtime metadata from every inline boundary. */
export function toAuthoredInlineDefinition(
  projection: PromptFile,
  original: AuthoredInlineWorkflowDefinition
): AuthoredInlineWorkflowDefinition {
  return restoreInlineTopology(projection, original, false);
}

/**
 * Restore authored topology for a run file: like
 * {@link toAuthoredInlineDefinition}, but each step keeps `_runtime.stepId`
 * and each `parallel` item gets `_runtime.groupId`, at every depth. Everything
 * else in `_runtime` is still removed.
 */
export function toRunInlineDefinition(
  projection: PromptFile,
  original: AuthoredInlineWorkflowDefinition
): AuthoredInlineWorkflowDefinition {
  return restoreInlineTopology(projection, original, true);
}

/**
 * Like {@link toAuthoredInlineDefinition}, but each step and group at this
 * level keeps the stable id it held in the projection, so a commit can tell
 * which recorded step an edited one came from (a moved, renamed or removed
 * step keeps its own). Server-side only: a definition from a client holds none.
 */
export function toIdentifiedInlineDefinition(
  projection: PromptFile,
  original: AuthoredInlineWorkflowDefinition
): AuthoredInlineWorkflowDefinition {
  return retainOwnLevelIdentities(toRunInlineDefinition(projection, original));
}

/** One server-staged wrapper edit, shared by root and joined-child commits. */
export function replaceEditedInlineWrapper(
  previous: SubWorkflowStep,
  path: InlinePath,
  authored: AuthoredInlineWorkflowDefinition,
  identified?: AuthoredInlineWorkflowDefinition,
  containingPresets?: PresetsPatch
): SubWorkflowStep {
  // Capture the vouched-for ids before filling can reuse a removed step's id.
  const retainedIds =
    identified === undefined
      ? undefined
      : new Set(
          readInlineIdentities(identified).stepIds.filter(
            (id): id is string => id !== undefined
          )
        );
  const replacement = replaceInlineWrapper(
    previous,
    path,
    identified ?? authored,
    { keepIdentities: true, containingPresets }
  );
  return mintAndCarryEditedWrapper(previous, replacement, path, retainedIds);
}

/**
 * Fill the stable ids of a server-built wrapper replacement, then carry the
 * recorded snapshots onto it. The single place a wrapper edit is minted and
 * carried, so every commit path gives the same snapshot outcome.
 */
export function mintAndCarryEditedWrapper(
  previous: SubWorkflowStep,
  replacement: SubWorkflowStep,
  path: InlinePath,
  retainedIds?: ReadonlySet<string>
): SubWorkflowStep {
  const minted = withInlineIdentities({ steps: [replacement] })
    .steps[0] as SubWorkflowStep;
  return carryEditedWorkflow(previous, minted, path, { retainedIds });
}

function restoreInlineTopology(
  projection: PromptFile,
  original: AuthoredInlineWorkflowDefinition,
  keepIdentities: boolean
): AuthoredInlineWorkflowDefinition {
  const finish = keepIdentities
    ? reduceInlineRuntimeToIdentities
    : stripInlineDefinitionRuntime;
  const root = structuredClone(projection) as Record<string, any>;
  const steps: WorkflowStep[] = root.steps ?? [];
  const groups: ParallelGroupDefinition[] = root.parallelGroups ?? [];
  delete root.parallelGroups;
  const shorthand =
    !isMultiStepInlineDefinition(original) &&
    steps.length === 1 &&
    groups.length === 0 &&
    root.finalStep === undefined &&
    Object.keys(root).every(
      (key) =>
        key === PROMPT_PROPERTIES.STEPS ||
        SHORTHAND_ROOT_KEYS.some((k) => k === key)
    );
  if (shorthand) {
    delete root.steps;
    return finish({
      ...steps[0],
      ...root,
    }) as AuthoredInlineWorkflowDefinition;
  }
  const originalItems = isMultiStepInlineDefinition(original)
    ? (original.steps ?? [])
    : [];
  const nested: unknown[] = [];
  for (let i = 0; i < steps.length;) {
    const group = groups.find((g) => g.startIndex === i);
    if (!group) {
      nested.push(steps[i++]);
      continue;
    }
    const old = originalItems[nested.length];
    const hadFailFast =
      old && typeof old === "object" && "parallel" in old && "failFast" in old;
    nested.push({
      parallel: steps.slice(i, group.endIndex + 1),
      ...(group.failFast !== true || hadFailFast
        ? { failFast: group.failFast }
        : {}),
      ...(keepIdentities
        ? { _runtime: { [INLINE_ID_FORMAT.GROUP_ID_KEY]: group.id } }
        : {}),
    });
    i = group.endIndex + 1;
  }
  if (nested.length || PROMPT_PROPERTIES.STEPS in original || steps.length)
    root.steps = nested;
  else delete root.steps;
  if (keepIdentities && hasEmptyParallelGroups(original) && groups.length === 0)
    root.parallelGroups = [];
  return finish(root) as AuthoredInlineWorkflowDefinition;
}

/** The body a wrapper runs, in its own definition namespace. */
export type WrapperBody =
  | {
      kind: typeof SUB_WORKFLOW_SOURCE_KINDS.INLINE;
      body: AuthoredInlineWorkflowDefinition;
    }
  | {
      kind: typeof SUB_WORKFLOW_SOURCE_KINDS.FILE;
      body: ResolvedWorkflowDefinition;
      snapshot: ResolvedWorkflowSnapshot;
    };

/** File wrappers have a body only after their snapshot has been recorded. */
export function wrapperBodyOf(
  step: WorkflowStep | undefined
): WrapperBody | undefined {
  if (step?.type !== STEP_TYPES.WORKFLOW) return undefined;
  if (typeof step.workflow !== "string")
    return { kind: SUB_WORKFLOW_SOURCE_KINDS.INLINE, body: step.workflow };
  const snapshot = step.resolvedWorkflow;
  return snapshot
    ? {
        kind: SUB_WORKFLOW_SOURCE_KINDS.FILE,
        body: snapshot.definition,
        snapshot,
      }
    : undefined;
}

/** Replace a wrapper's body without changing its source or snapshot identity. */
export function withWrapperBody(
  step: SubWorkflowStep,
  body: WrapperBody["body"]
): SubWorkflowStep {
  if (typeof step.workflow !== "string") return { ...step, workflow: body };
  if (!step.resolvedWorkflow)
    throw new Error("File workflow has no recorded snapshot");
  if (!isMultiStepInlineDefinition(body))
    throw new Error("A file workflow snapshot requires a queue definition");
  return {
    ...step,
    resolvedWorkflow: {
      ...step.resolvedWorkflow,
      definition: body,
    },
  };
}

/** Resolve a wrapper in a flat definition, using carried or positional IDs. */
export function resolveInlineWrapper(
  definition: PromptFile,
  segment: string
): SubWorkflowStep | undefined {
  const step = findInlinePathStep(definition, segment);
  return step?.type === STEP_TYPES.WORKFLOW && wrapperBodyOf(step) !== undefined
    ? step
    : undefined;
}

/** The step one inline path segment names in `definition`, of any kind. */
export function findInlinePathStep(
  definition: PromptFile,
  segment: string
): WorkflowStep | undefined {
  return segment === STEP_KEY_FORMAT.FINAL_STEP
    ? (definition.finalStep ?? undefined)
    : definition.steps?.find((item) => item._runtime?.stepId === segment);
}

/** Walk from the top-level definition to the wrapper named by a path. */
export function resolveInlinePath(
  definition: PromptFile,
  path: InlinePath
): SubWorkflowStep | undefined {
  let current = definition;
  let wrapper: SubWorkflowStep | undefined;
  for (const segment of path) {
    wrapper = resolveInlineWrapper(current, segment);
    if (!wrapper) return undefined;
    current = projectInlineDefinition(wrapperBodyOf(wrapper)!.body);
  }
  return wrapper;
}

/**
 * The flat definition `path` names in `definition`, descending through every
 * body the accessor knows: an inline body, or a file wrapper's recorded
 * snapshot. Undefined when a segment names no wrapper with a body (a file
 * wrapper that has no snapshot yet has nothing to descend into).
 */
export function projectedDefinitionAt(
  definition: PromptFile,
  path: InlinePath
): PromptFile | undefined {
  let current = definition;
  for (const segment of path) {
    const body = wrapperBodyOf(resolveInlineWrapper(current, segment));
    if (!body) return undefined;
    current = projectInlineDefinition(body.body);
  }
  return current;
}

/** The wrapper `path` names below `wrapper`; `wrapper` itself for an empty path. */
export function wrapperAtPath(
  wrapper: SubWorkflowStep,
  path: InlinePath
): SubWorkflowStep | undefined {
  let current: SubWorkflowStep | undefined = wrapper;
  for (const segment of path) {
    const body = wrapperBodyOf(current);
    if (!body) return undefined;
    current = resolveInlineWrapper(projectInlineDefinition(body.body), segment);
  }
  return current;
}

/**
 * Whether `authored` changes the `trustedExternalRoots` of the file `body`
 * (phase 5 §5): a file's trust approvals are keyed by its identity, so a run's
 * copy of it may not widen or narrow them.
 */
export function changesFileTrustedRoots(
  body: ResolvedWorkflowDefinition,
  authored: AuthoredInlineWorkflowDefinition
): boolean {
  const next =
    PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS in authored
      ? authored.trustedExternalRoots
      : undefined;
  // `null` is an explicit "no external roots", which unset is not.
  const key = (roots: unknown) =>
    roots === undefined ? undefined : JSON.stringify(roots);
  return key(body.trustedExternalRoots) !== key(next);
}

/** Strip the file-only trust key before checking inline authored keys. */
export function withoutTrustedExternalRoots(
  authored: AuthoredInlineWorkflowDefinition
): AuthoredInlineWorkflowDefinition {
  if (!(PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS in authored)) return authored;
  const { trustedExternalRoots: _roots, ...definition } = authored;
  return definition;
}

/** Replace a descendant definition; an empty path names the supplied wrapper. */
export function replaceInlineWrapper(
  topLevelWrapper: SubWorkflowStep,
  path: InlinePath,
  authored: AuthoredInlineWorkflowDefinition,
  options: {
    readonly keepIdentities?: boolean;
    /** Presets to add to the immediate containing definition (`path.length === 1`). */
    readonly containingPresets?: PresetsPatch;
  } = {}
): SubWorkflowStep {
  if (path.length === 0)
    return withWrapperBody(
      topLevelWrapper,
      structuredClone(
        options.keepIdentities
          ? authored
          : stripInlineDefinitionRuntime(authored)
      )
    );
  const body = wrapperBodyOf(topLevelWrapper);
  if (!body) throw new Error("File workflow has no recorded snapshot");
  const original = body.body;
  const projection = projectInlineDefinition(original);
  const child = resolveInlineWrapper(projection, path[0]);
  if (!child) throw new Error(`Inline wrapper not found: ${path[0]}`);
  const replacement = replaceInlineWrapper(
    child,
    path.slice(1),
    authored,
    options
  );
  if (path.length === 1 && options.containingPresets) {
    const mergedPresets = mergePresetsPatch(
      projection,
      options.containingPresets,
      PRESETS_PATCH_ACTIONS.UPDATE_PROPERTIES
    );
    if (mergedPresets) Object.assign(projection, mergedPresets);
  }
  if (path[0] === STEP_KEY_FORMAT.FINAL_STEP)
    projection.finalStep = replacement;
  else
    projection.steps = projection.steps?.map((step) =>
      step === child ? replacement : step
    );
  return withWrapperBody(
    topLevelWrapper,
    options.keepIdentities
      ? toRunInlineDefinition(projection, original)
      : toAuthoredInlineDefinition(projection, original)
  );
}

/**
 * Resolve the authored node behind a projected step, without changing its shape
 * or filling IDs in the stored body. The projection supplies positional IDs.
 */
export function findAuthoredInlinePathStep(
  body: AuthoredInlineWorkflowDefinition,
  segment: string
): WorkflowStep | undefined {
  const projection = projectInlineDefinition(body);
  const found = findInlinePathStep(projection, segment);
  if (!found) return undefined;
  if (segment === STEP_KEY_FORMAT.FINAL_STEP)
    return isMultiStepInlineDefinition(body)
      ? (body.finalStep ?? undefined)
      : undefined;
  if (!isMultiStepInlineDefinition(body)) return body;
  const steps = (body.steps ?? []).flatMap((item) =>
    PROMPT_PROPERTIES.PARALLEL in item ? item.parallel : [item]
  );
  return steps[projection.steps!.indexOf(found)];
}
