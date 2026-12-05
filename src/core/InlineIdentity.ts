/**
 * Stable ids for the steps and parallel groups inside an inline sub-workflow
 * body.
 *
 * A run file stores `_runtime.stepId` on each queue step or parallel member of
 * an inline body and `_runtime.groupId` on each `parallel` item, so a step keeps
 * its id when a sibling is added, moved or promoted into a group. Ids are per
 * definition: every nested body has its own namespace, like positional ids.
 * Authored files never carry them (`inlineForbiddenKeyIssues` allows them in
 * run files only), and every authored exit strips them.
 *
 * Node-free on purpose: the dashboard bundles this module, like `StepIdentity`.
 */
import type {
  ParallelGroupDefinition,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  INLINE_ID_FORMAT,
  PROMPT_PROPERTIES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
} from "../types/DashboardConstants";
import {
  INLINE_BOUNDARY_KINDS,
  visitInlineDefinitionBoundaries,
} from "../utils/InlineWorkflowDefinitionWalker";
import { isRecord } from "../utils/JsonTypeGuards";

type Obj = Record<string, unknown>;

const { STEP_ID_KEY, GROUP_ID_KEY, GROUP_PREFIX } = INLINE_ID_FORMAT;
const { POSITIONAL_PREFIX, GROUP_MEMBER_SEPARATOR } = STEP_KEY_FORMAT;

/** Mints ids for steps and groups added to a definition that already has some. */
export interface InlineIdAllocator {
  stepId(): string;
  groupId(): string;
}

/**
 * The ids of one definition's flat steps and groups, in the order both
 * normalization and projection use (queue order, a group's members in place).
 * `undefined` marks a step or group that holds none yet.
 */
export interface InlineIdentities {
  readonly stepIds: readonly (string | undefined)[];
  readonly groupIds: readonly (string | undefined)[];
}

/** The part of a flat definition an allocator needs to find the ids in use. */
export interface InlineIdAllocatorSource {
  readonly steps?: readonly WorkflowStep[];
  readonly parallelGroups?: readonly Pick<ParallelGroupDefinition, "id">[];
}

/** Whether a body is the queue form (mirrors `isMultiStepInlineDefinition`). */
function hasQueueShape(definition: Obj): boolean {
  return (
    PROMPT_PROPERTIES.STEPS in definition ||
    PROMPT_PROPERTIES.FINAL_STEP in definition
  );
}

function isParallelItem(item: unknown): item is Obj {
  return isRecord(item) && Array.isArray(item[PROMPT_PROPERTIES.PARALLEL]);
}

function readIdentity(node: unknown, key: string): string | undefined {
  if (!isRecord(node)) return undefined;
  const runtime = node[PROMPT_PROPERTIES.RUNTIME];
  if (!isRecord(runtime)) return undefined;
  const value = runtime[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** The group id a `parallel` item holds, if any. */
export function readInlineGroupId(item: unknown): string | undefined {
  return readIdentity(item, GROUP_ID_KEY);
}

/**
 * Whether a boundary's `_runtime` holds exactly one stable id of the right
 * kind: `stepId` on a step or member, `groupId` on a `parallel` item, and
 * nothing on a `finalStep` (which is addressed by its constant key).
 */
export function isStableIdRuntime(node: Obj, isFinalStep: boolean): boolean {
  const runtime = node[PROMPT_PROPERTIES.RUNTIME];
  if (isFinalStep || !isRecord(runtime)) return false;
  const keys = Object.keys(runtime);
  const key = isParallelItem(node) ? GROUP_ID_KEY : STEP_ID_KEY;
  return (
    keys.length === 1 &&
    keys[0] === key &&
    readIdentity(node, key) !== undefined
  );
}

function withIdentity<T extends Obj>(node: T, key: string, id: string): T {
  const runtime = node[PROMPT_PROPERTIES.RUNTIME];
  return {
    ...node,
    [PROMPT_PROPERTIES.RUNTIME]: {
      ...(isRecord(runtime) ? runtime : {}),
      [key]: id,
    },
  };
}

/** The leading integer of `<prefix><n>…`, or 0 when `id` is not of that form. */
function leadingOrdinal(id: string | undefined, prefix: string): number {
  if (id === undefined || !id.startsWith(prefix)) return 0;
  const match = /^\d+/.exec(id.slice(prefix.length));
  return match ? Number(match[0]) : 0;
}

/**
 * Whether `id` is in an inline body's step-id scheme (`p<N>`, `p<N>.<M>`),
 * as opposed to a UUID a queue minted. A redo brings back such an id.
 */
export function isInlineStepId(id: string | undefined): boolean {
  return leadingOrdinal(id, POSITIONAL_PREFIX) > 0;
}

/** Whether `id` is in an inline body's group-id scheme (`inline-<N>`). */
export function isInlineGroupId(id: string | undefined): boolean {
  return leadingOrdinal(id, GROUP_PREFIX) > 0;
}

function highestOrdinal(
  ids: readonly (string | undefined)[],
  prefix: string
): number {
  return ids.reduce<number>(
    (highest, id) => Math.max(highest, leadingOrdinal(id, prefix)),
    0
  );
}

/**
 * Allocator over a flat definition (a joined child, a projection): each call
 * returns the next id above every one in use, `p<N+1>` and `inline-<G+1>`.
 */
export function inlineIdAllocator(
  definition: InlineIdAllocatorSource
): InlineIdAllocator {
  let step = highestOrdinal(
    (definition.steps ?? []).map((s) => s._runtime?.stepId),
    POSITIONAL_PREFIX
  );
  let group = highestOrdinal(
    (definition.parallelGroups ?? []).map((g) => g.id),
    GROUP_PREFIX
  );
  return {
    stepId: () => `${POSITIONAL_PREFIX}${++step}`,
    groupId: () => `${GROUP_PREFIX}${++group}`,
  };
}

/** Steps and members of a queue, flattened in queue order. */
function flatSteps(items: readonly unknown[]): unknown[] {
  return items.flatMap((item) =>
    isParallelItem(item)
      ? (item[PROMPT_PROPERTIES.PARALLEL] as unknown[])
      : [item]
  );
}

/**
 * The ids a definition holds, in flat order. A single-step shorthand has none
 * to read: its step is the definition root, which cannot carry `_runtime`.
 */
export function readInlineIdentities(definition: unknown): InlineIdentities {
  if (!isRecord(definition) || !hasQueueShape(definition))
    return { stepIds: [], groupIds: [] };
  const items = Array.isArray(definition[PROMPT_PROPERTIES.STEPS])
    ? (definition[PROMPT_PROPERTIES.STEPS] as unknown[])
    : [];
  return {
    stepIds: flatSteps(items).map((step) => readIdentity(step, STEP_ID_KEY)),
    groupIds: items
      .filter(isParallelItem)
      .map((item) => readIdentity(item, GROUP_ID_KEY)),
  };
}

/**
 * `file` with `identities` applied to its flat steps and groups: a step gets
 * `_runtime.stepId`, a group its `id`. Positions without an id are left as
 * they are. Returns a copy; the input is untouched.
 */
export function applyInlineIdentities<
  T extends {
    steps?: WorkflowStep[];
    parallelGroups?: ParallelGroupDefinition[];
  },
>(file: T, identities: InlineIdentities): T {
  const copy = { ...file };
  if (file.steps) {
    copy.steps = file.steps.map((step, index) => {
      const id = identities.stepIds[index];
      return id === undefined
        ? step
        : ({
            ...step,
            _runtime: { ...step._runtime, stepId: id },
          } as WorkflowStep);
    });
  }
  if (file.parallelGroups) {
    copy.parallelGroups = file.parallelGroups.map((group, index) => {
      const id = identities.groupIds[index];
      return id === undefined ? group : { ...group, id };
    });
  }
  return copy;
}

/**
 * Recurse into the inline body of a workflow step, or into the snapshot of a
 * file wrapper (its own id namespace), keeping the step when nothing changed.
 */
function fillNested(step: Obj, deep: boolean): Obj {
  const body = step[PROMPT_PROPERTIES.WORKFLOW_REF];
  if (!deep || step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW)
    return step;
  if (typeof body === "string") return fillSnapshot(step);
  if (!isRecord(body)) return step;
  const filled = fillDefinition(body, deep);
  return filled === body
    ? step
    : { ...step, [PROMPT_PROPERTIES.WORKFLOW_REF]: filled };
}

/** A file wrapper with ids filled inside its `resolvedWorkflow.definition`. */
function fillSnapshot(step: Obj): Obj {
  const snapshot = step[PROMPT_PROPERTIES.RESOLVED_WORKFLOW];
  if (!isRecord(snapshot)) return step;
  const definition = snapshot[PROMPT_PROPERTIES.SNAPSHOT_DEFINITION];
  if (!isRecord(definition)) return step;
  const filled = fillDefinition(definition, true);
  return filled === definition
    ? step
    : {
        ...step,
        [PROMPT_PROPERTIES.RESOLVED_WORKFLOW]: {
          ...snapshot,
          [PROMPT_PROPERTIES.SNAPSHOT_DEFINITION]: filled,
        },
      };
}

function fillStep(step: unknown, mint: () => string, deep: boolean): unknown {
  if (!isRecord(step)) return step;
  const identified =
    readIdentity(step, STEP_ID_KEY) === undefined
      ? withIdentity(step, STEP_ID_KEY, mint())
      : step;
  return fillNested(identified, deep);
}

/**
 * Give every queue step and parallel member a step id and every `parallel`
 * item a group id. A kind with no ids at all gets the positional ones
 * (`p<n>`, `p<n>.<m>`, `inline-<k>`); otherwise each missing one gets the next
 * id above those in use.
 */
function fillItems(items: readonly unknown[], deep: boolean): unknown[] {
  const existingStepIds = flatSteps(items).map((s) =>
    readIdentity(s, STEP_ID_KEY)
  );
  const existingGroupIds = items
    .filter(isParallelItem)
    .map((item) => readIdentity(item, GROUP_ID_KEY));
  const stepsPositional = existingStepIds.every((id) => id === undefined);
  const groupsPositional = existingGroupIds.every((id) => id === undefined);
  let stepOrdinal = highestOrdinal(existingStepIds, POSITIONAL_PREFIX);
  let groupOrdinal = highestOrdinal(existingGroupIds, GROUP_PREFIX);
  let position = 0;
  let groupPosition = 0;
  let changed = false;
  const filled = items.map((item) => {
    position += 1;
    let next: unknown;
    if (isParallelItem(item)) {
      groupPosition += 1;
      const members = (item[PROMPT_PROPERTIES.PARALLEL] as unknown[]).map(
        (member, index) =>
          fillStep(
            member,
            () =>
              stepsPositional
                ? `${POSITIONAL_PREFIX}${position}${GROUP_MEMBER_SEPARATOR}${index + 1}`
                : `${POSITIONAL_PREFIX}${++stepOrdinal}`,
            deep
          )
      );
      const withGroupId =
        readIdentity(item, GROUP_ID_KEY) === undefined
          ? withIdentity(
              item,
              GROUP_ID_KEY,
              groupsPositional
                ? `${GROUP_PREFIX}${groupPosition}`
                : `${GROUP_PREFIX}${++groupOrdinal}`
            )
          : item;
      next = members.every(
        (member, index) =>
          member === (item[PROMPT_PROPERTIES.PARALLEL] as unknown[])[index]
      )
        ? withGroupId
        : { ...withGroupId, [PROMPT_PROPERTIES.PARALLEL]: members };
    } else {
      next = fillStep(
        item,
        () =>
          stepsPositional
            ? `${POSITIONAL_PREFIX}${position}`
            : `${POSITIONAL_PREFIX}${++stepOrdinal}`,
        deep
      );
    }
    changed ||= next !== item;
    return next;
  });
  return changed ? filled : (items as unknown[]);
}

/**
 * Fill one definition, and with `deep` everything nested in it; the same
 * object when complete.
 */
function fillDefinition(definition: Obj, deep: boolean): Obj {
  if (!hasQueueShape(definition)) return fillNested(definition, deep);
  const items = definition[PROMPT_PROPERTIES.STEPS];
  const steps = Array.isArray(items) ? fillItems(items, deep) : items;
  const finalStep = definition[PROMPT_PROPERTIES.FINAL_STEP];
  const filledFinal = isRecord(finalStep)
    ? fillNested(finalStep, deep)
    : finalStep;
  if (steps === items && filledFinal === finalStep) return definition;
  return {
    ...definition,
    ...(steps === items ? {} : { [PROMPT_PROPERTIES.STEPS]: steps }),
    ...(filledFinal === finalStep
      ? {}
      : { [PROMPT_PROPERTIES.FINAL_STEP]: filledFinal }),
  };
}

/**
 * `body`, an inline definition, with ids filled at every depth. Idempotent and
 * pure: ids present are kept, and the input is returned itself when nothing
 * was missing.
 */
export function withInlineDefinitionIdentities<T>(body: T): T {
  return isRecord(body) ? (fillDefinition(body, true) as T) : body;
}

/**
 * `body` with ids filled at its own level only, leaving every nested body as
 * it is. A projection shows one level, so it fills just that one.
 */
export function withInlineLevelIdentities<T>(body: T): T {
  return isRecord(body) ? (fillDefinition(body, false) as T) : body;
}

/**
 * `file` (a draft or run file's definition) with ids filled in every inline
 * body at every depth: queue steps, parallel members and `finalStep`. The same
 * object when nothing was missing.
 */
export function withInlineIdentities<T extends object>(file: T): T {
  const source = file as Obj;
  const steps = source[PROMPT_PROPERTIES.STEPS];
  const finalStep = source[PROMPT_PROPERTIES.FINAL_STEP];
  const filledSteps = Array.isArray(steps)
    ? mapKeepingIdentity(steps, (step) =>
        isRecord(step) ? fillNested(step, true) : step
      )
    : steps;
  const filledFinal = isRecord(finalStep)
    ? fillNested(finalStep, true)
    : finalStep;
  if (filledSteps === steps && filledFinal === finalStep) return file;
  return {
    ...file,
    ...(filledSteps === steps
      ? {}
      : { [PROMPT_PROPERTIES.STEPS]: filledSteps }),
    ...(filledFinal === finalStep
      ? {}
      : { [PROMPT_PROPERTIES.FINAL_STEP]: filledFinal }),
  };
}

function mapKeepingIdentity<T>(
  items: readonly T[],
  map: (item: T) => T
): T[] | readonly T[] {
  const mapped = items.map(map);
  return mapped.every((item, index) => item === items[index]) ? items : mapped;
}

/**
 * Remove the stable ids from every inline body, dropping a `_runtime` they
 * leave empty. The inverse of {@link withInlineDefinitionIdentities} for a body
 * that holds no other runtime; the authored exits go through
 * `stripInlineDefinitionRuntime`, which also removes anything else.
 */
export function stripInlineIdentities<T>(definition: T): T {
  let hasIdentity = false;
  visitInlineDefinitionBoundaries(definition, "", ({ node }) => {
    hasIdentity ||=
      readIdentity(node, STEP_ID_KEY) !== undefined ||
      readIdentity(node, GROUP_ID_KEY) !== undefined;
  });
  if (!hasIdentity) return definition;
  const clone = structuredClone(definition);
  visitInlineDefinitionBoundaries(clone, "", ({ node }) => {
    const runtime = node[PROMPT_PROPERTIES.RUNTIME];
    if (!isRecord(runtime)) return;
    delete runtime[STEP_ID_KEY];
    delete runtime[GROUP_ID_KEY];
    if (Object.keys(runtime).length === 0)
      delete node[PROMPT_PROPERTIES.RUNTIME];
  });
  return clone;
}

/**
 * The run form of an inline body: every boundary's `_runtime` reduced to its
 * stable id (`stepId` on a step or member, `groupId` on a `parallel` item) and
 * nothing at a definition root or on a `finalStep`. The id-preserving
 * counterpart of `stripInlineDefinitionRuntime`.
 */
export function reduceInlineRuntimeToIdentities<T>(definition: T): T {
  const clone = structuredClone(definition);
  visitInlineDefinitionBoundaries(clone, "", ({ node, kind, pointer }) => {
    const isFinal = pointer.endsWith(`/${PROMPT_PROPERTIES.FINAL_STEP}`);
    const key = isParallelItem(node) ? GROUP_ID_KEY : STEP_ID_KEY;
    const id =
      kind === INLINE_BOUNDARY_KINDS.STEP && !isFinal
        ? readIdentity(node, key)
        : undefined;
    if (id === undefined) delete node[PROMPT_PROPERTIES.RUNTIME];
    else node[PROMPT_PROPERTIES.RUNTIME] = { [key]: id };
  });
  return clone;
}

/**
 * `definition` (a copy) keeping, at its own level only, the step and group ids
 * that are in the body scheme (`p<n>`, `inline-<n>`) and not already taken by
 * an earlier step or group; every other id is removed so that filling mints a
 * fresh one. A step the queue created holds an id of another scheme, and a copy
 * of a step could hold its original's. Nested bodies are left as they are.
 */
export function retainOwnLevelIdentities<T>(definition: T): T {
  if (!isRecord(definition) || !hasQueueShape(definition)) return definition;
  const clone = structuredClone(definition) as Obj;
  const items = clone[PROMPT_PROPERTIES.STEPS];
  if (!Array.isArray(items)) return clone as T;
  const taken = new Set<string>();
  const retain = (
    node: unknown,
    key: string,
    valid: (id?: string) => boolean
  ) => {
    if (!isRecord(node)) return;
    const id = readIdentity(node, key);
    if (id !== undefined && valid(id) && !taken.has(id)) {
      taken.add(id);
      return;
    }
    const runtime = node[PROMPT_PROPERTIES.RUNTIME];
    if (!isRecord(runtime)) return;
    delete runtime[key];
    if (Object.keys(runtime).length === 0)
      delete node[PROMPT_PROPERTIES.RUNTIME];
  };
  for (const item of items) {
    if (isParallelItem(item)) {
      retain(item, GROUP_ID_KEY, isInlineGroupId);
      for (const member of item[PROMPT_PROPERTIES.PARALLEL] as unknown[])
        retain(member, STEP_ID_KEY, isInlineStepId);
    } else retain(item, STEP_ID_KEY, isInlineStepId);
  }
  return clone as T;
}
