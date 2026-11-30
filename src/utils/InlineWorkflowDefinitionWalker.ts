import { PROMPT_PROPERTIES, STEP_TYPES } from "../types/DashboardConstants";
import { isRecord } from "./JsonTypeGuards";

export const INLINE_BOUNDARY_KINDS = {
  /** The root of an inline workflow definition (any authored shape). */
  DEFINITION: "definition",
  /** A queue step, a parallel group or member, or a `finalStep`. */
  STEP: "step",
} as const;

export type InlineBoundaryKind =
  (typeof INLINE_BOUNDARY_KINDS)[keyof typeof INLINE_BOUNDARY_KINDS];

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
  visit: (boundary: InlineBoundary) => void
): void {
  walkDefinition(definition, pointer, visit, new Set());
}

function walkDefinition(
  definition: unknown,
  pointer: string,
  visit: (boundary: InlineBoundary) => void,
  ancestors: Set<object>
): void {
  // An aliased YAML anchor can make a document cyclic.
  if (!isRecord(definition) || ancestors.has(definition)) return;
  ancestors.add(definition);
  visit({ node: definition, kind: INLINE_BOUNDARY_KINDS.DEFINITION, pointer });
  walkNestedDefinition(definition, pointer, visit, ancestors);
  const steps = definition[PROMPT_PROPERTIES.STEPS];
  if (Array.isArray(steps)) {
    steps.forEach((item, index) => {
      const itemPointer = `${pointer}/${PROMPT_PROPERTIES.STEPS}/${index}`;
      const members = isRecord(item) ? item[PROMPT_PROPERTIES.PARALLEL] : null;
      if (!Array.isArray(members)) {
        walkStep(item, itemPointer, visit, ancestors);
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
          visit,
          ancestors
        )
      );
    });
  }
  walkStep(
    definition[PROMPT_PROPERTIES.FINAL_STEP],
    `${pointer}/${PROMPT_PROPERTIES.FINAL_STEP}`,
    visit,
    ancestors
  );
  ancestors.delete(definition);
}

function walkStep(
  step: unknown,
  pointer: string,
  visit: (boundary: InlineBoundary) => void,
  ancestors: Set<object>
): void {
  if (!isRecord(step) || ancestors.has(step)) return;
  ancestors.add(step);
  visit({ node: step, kind: INLINE_BOUNDARY_KINDS.STEP, pointer });
  walkNestedDefinition(step, pointer, visit, ancestors);
  ancestors.delete(step);
}

function walkNestedDefinition(
  step: Record<string, unknown>,
  pointer: string,
  visit: (boundary: InlineBoundary) => void,
  ancestors: Set<object>
): void {
  if (step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW) return;
  walkDefinition(
    step[PROMPT_PROPERTIES.WORKFLOW_REF],
    `${pointer}/${PROMPT_PROPERTIES.WORKFLOW_REF}`,
    visit,
    ancestors
  );
}

/**
 * The inline definition without run metadata at any definition or step
 * boundary inside it, for converting trusted run content to authored content.
 * Returns the input itself when it has none.
 */
export function stripInlineDefinitionRuntime<T>(definition: T): T {
  let hasRuntime = false;
  visitInlineDefinitionBoundaries(definition, "", ({ node }) => {
    hasRuntime ||= PROMPT_PROPERTIES.RUNTIME in node;
  });
  if (!hasRuntime) return definition;
  const clone = structuredClone(definition);
  visitInlineDefinitionBoundaries(clone, "", ({ node }) => {
    delete node[PROMPT_PROPERTIES.RUNTIME];
  });
  return clone;
}
