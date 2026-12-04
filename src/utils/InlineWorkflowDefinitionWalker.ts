import { PROMPT_PROPERTIES, STEP_TYPES } from "../types/DashboardConstants";
import { isRecord } from "./JsonTypeGuards";

export const INLINE_BOUNDARY_KINDS = {
  /** The root of an inline workflow definition (any authored shape). */
  DEFINITION: "definition",
  /** A queue step, a parallel group or member, or a `finalStep`. */
  STEP: "step",
  /**
   * The root of a `resolvedWorkflow.definition`: a workflow file's recorded
   * definition, a separate file reference base from the run that holds it.
   * Visited only when a caller opts in (`snapshots`).
   */
  SNAPSHOT: "snapshot",
} as const;

export type InlineBoundaryKind =
  (typeof INLINE_BOUNDARY_KINDS)[keyof typeof INLINE_BOUNDARY_KINDS];

export interface InlineWalkOptions {
  /**
   * Also descend into the `resolvedWorkflow.definition` of a file wrapper,
   * visiting its root as a `SNAPSHOT` boundary. Off by default: a snapshot is
   * a separate file reference base, so path rebasing, bundle reference
   * collection and run-metadata stripping must not enter it.
   */
  readonly snapshots?: boolean;
}

export interface InlineBoundary {
  readonly node: Record<string, unknown>;
  readonly kind: InlineBoundaryKind;
  /** JSON pointer of `node`, built on the pointer given to the walk. */
  readonly pointer: string;
}

/**
 * Visit every definition and step boundary of an inline workflow definition,
 * descending only through workflow structure: `steps`, `parallel` members,
 * `finalStep` and nested inline `workflow` objects. Arbitrary objects such as
 * `vars` or `env` are never entered, so a variable named like a reserved key
 * is not mistaken for one. The visited objects are the live ones, so a caller
 * may edit them.
 *
 * @param definition The inline definition (the `workflow` object of a step).
 * @param pointer JSON pointer of `definition` in its document.
 */
export function visitInlineDefinitionBoundaries(
  definition: unknown,
  pointer: string,
  visit: (boundary: InlineBoundary) => void,
  options: InlineWalkOptions = {}
): void {
  walkDefinition(
    definition,
    pointer,
    { visit, snapshots: options.snapshots === true, ancestors: new Set() },
    INLINE_BOUNDARY_KINDS.DEFINITION
  );
}

/**
 * Visit the snapshot of a file wrapper step (`resolvedWorkflow.definition`, a
 * `SNAPSHOT` boundary) and everything inside it, snapshots of nested file
 * wrappers included. Visits nothing for a step without one.
 *
 * @param step The wrapper step.
 * @param stepPointer JSON pointer of `step` in its document.
 */
export function visitResolvedWorkflowBoundaries(
  step: unknown,
  stepPointer: string,
  visit: (boundary: InlineBoundary) => void
): void {
  const ctx = { visit, snapshots: true, ancestors: new Set<object>() };
  walkSnapshot(step, stepPointer, ctx);
}

interface WalkContext {
  readonly visit: (boundary: InlineBoundary) => void;
  readonly snapshots: boolean;
  readonly ancestors: Set<object>;
}

function walkDefinition(
  definition: unknown,
  pointer: string,
  ctx: WalkContext,
  rootKind: InlineBoundaryKind
): void {
  const { visit, ancestors } = ctx;
  // An aliased YAML anchor can make a document cyclic.
  if (!isRecord(definition) || ancestors.has(definition)) return;
  ancestors.add(definition);
  visit({ node: definition, kind: rootKind, pointer });
  walkNestedDefinition(definition, pointer, ctx);
  const steps = definition[PROMPT_PROPERTIES.STEPS];
  if (Array.isArray(steps)) {
    steps.forEach((item, index) => {
      const itemPointer = `${pointer}/${PROMPT_PROPERTIES.STEPS}/${index}`;
      const members = isRecord(item) ? item[PROMPT_PROPERTIES.PARALLEL] : null;
      if (!Array.isArray(members)) {
        walkStep(item, itemPointer, ctx);
        return;
      }
      visit({
        node: item as Record<string, unknown>,
        kind: INLINE_BOUNDARY_KINDS.STEP,
        pointer: itemPointer,
      });
      members.forEach((member, memberIndex) =>
        walkStep(
          member,
          `${itemPointer}/${PROMPT_PROPERTIES.PARALLEL}/${memberIndex}`,
          ctx
        )
      );
    });
  }
  walkStep(
    definition[PROMPT_PROPERTIES.FINAL_STEP],
    `${pointer}/${PROMPT_PROPERTIES.FINAL_STEP}`,
    ctx
  );
  ancestors.delete(definition);
}

function walkStep(step: unknown, pointer: string, ctx: WalkContext): void {
  const { visit, ancestors } = ctx;
  if (!isRecord(step) || ancestors.has(step)) return;
  ancestors.add(step);
  visit({ node: step, kind: INLINE_BOUNDARY_KINDS.STEP, pointer });
  walkNestedDefinition(step, pointer, ctx);
  ancestors.delete(step);
}

function walkNestedDefinition(
  step: Record<string, unknown>,
  pointer: string,
  ctx: WalkContext
): void {
  if (step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW) return;
  walkDefinition(
    step[PROMPT_PROPERTIES.WORKFLOW_REF],
    `${pointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
    ctx,
    INLINE_BOUNDARY_KINDS.DEFINITION
  );
  if (ctx.snapshots) walkSnapshot(step, pointer, ctx);
}

/** The snapshot of a file wrapper, when it has a record `definition`. */
function walkSnapshot(step: unknown, pointer: string, ctx: WalkContext): void {
  if (
    !isRecord(step) ||
    typeof step[PROMPT_PROPERTIES.WORKFLOW_REF] !== "string"
  )
    return;
  const snapshot = step[PROMPT_PROPERTIES.RESOLVED_WORKFLOW];
  if (!isRecord(snapshot)) return;
  walkDefinition(
    snapshot[PROMPT_PROPERTIES.SNAPSHOT_DEFINITION],
    `${pointer}/${PROMPT_PROPERTIES.RESOLVED_WORKFLOW}/${PROMPT_PROPERTIES.SNAPSHOT_DEFINITION}`,
    ctx,
    INLINE_BOUNDARY_KINDS.SNAPSHOT
  );
}

/** Keys only a run file holds: removed wherever a definition leaves its run. */
const RUN_ONLY_STEP_KEYS = [
  PROMPT_PROPERTIES.RUNTIME,
  PROMPT_PROPERTIES.RESOLVED_WORKFLOW,
] as const;

function hasRunOnlyContent(node: Record<string, unknown>): boolean {
  return RUN_ONLY_STEP_KEYS.some((key) => key in node);
}

function deleteRunOnlyContent(node: Record<string, unknown>): void {
  for (const key of RUN_ONLY_STEP_KEYS) delete node[key];
}

/**
 * The inline definition without run content at any definition or step
 * boundary inside it, for converting trusted run content to authored content:
 * `_runtime` everywhere, and the whole `resolvedWorkflow` snapshot of a file
 * wrapper (a snapshot is removed at its wrapper; its body is never entered).
 * Returns the input itself when it has none.
 */
export function stripInlineDefinitionRuntime<T>(definition: T): T {
  let hasRunOnly = false;
  visitInlineDefinitionBoundaries(definition, "", ({ node }) => {
    hasRunOnly ||= hasRunOnlyContent(node);
  });
  if (!hasRunOnly) return definition;
  const clone = structuredClone(definition);
  visitInlineDefinitionBoundaries(clone, "", ({ node }) =>
    deleteRunOnlyContent(node)
  );
  return clone;
}

/**
 * A step without run content: its own `_runtime` and `resolvedWorkflow`, and
 * what `stripInlineDefinitionRuntime` removes from inside its inline
 * definition. The single helper behind every exit that must not carry a run's
 * content out (seeding, Extract, timeline snapshots, clipboard copies).
 * Returns the input itself when it has none.
 */
export function stripRunOnlyStepContent<T extends object>(step: T): T {
  const record = step as Record<string, unknown>;
  const inline = record[PROMPT_PROPERTIES.WORKFLOW_REF];
  const strippedInline = stripInlineDefinitionRuntime(inline);
  if (strippedInline === inline && !hasRunOnlyContent(record)) return step;
  const clone: Record<string, unknown> = { ...record };
  deleteRunOnlyContent(clone);
  if (strippedInline !== inline) {
    clone[PROMPT_PROPERTIES.WORKFLOW_REF] = strippedInline;
  }
  return clone as T;
}
