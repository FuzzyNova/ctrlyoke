import { PROMPT_PROPERTIES, STEP_TYPES } from "../types/DashboardConstants";
import { isRecord } from "./JsonTypeGuards";

/** Path segments from the document root, e.g. `["steps", 2, "endCondition"]`. */
export type WorkflowPath = readonly (string | number)[];

/** The value at `path` in a partially parsed document, or `undefined`. */
export function valueAt(root: unknown, path: WorkflowPath): unknown {
  let node = root;
  for (const segment of path) {
    if (Array.isArray(node) && typeof segment === "number") {
      node = node[segment];
    } else if (isRecord(node) && typeof segment === "string") {
      node = node[segment];
    } else {
      return undefined;
    }
  }
  return node;
}

/** Convert an RFC 6901 JSON Pointer to the path shape used by workflow locations. */
export function workflowPathFromInstancePath(
  instancePath: string,
  parsedDocument?: unknown
): WorkflowPath {
  if (instancePath === "") return [];
  if (!instancePath.startsWith("/")) return [];
  let current: unknown = parsedDocument;
  return instancePath
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((segment) => {
      const key: string | number =
        Array.isArray(current) && /^\d+$/.test(segment)
          ? Number(segment)
          : segment;
      current =
        current != null
          ? (current as Record<string | number, unknown>)[key]
          : undefined;
      return key;
    });
}

export function isSubWorkflowNode(node: unknown): boolean {
  return (
    isRecord(node) && node[PROMPT_PROPERTIES.STEP_TYPE] === STEP_TYPES.WORKFLOW
  );
}

/**
 * How many segments, counting from `definitionLength`, address a step slot of
 * the definition that starts there: `steps/N`, `steps/N/parallel/M` or
 * `finalStep`. 0 when `path` does not enter a step slot.
 */
export function stepSlotLength(
  path: WorkflowPath,
  definitionLength: number
): number {
  const head = path[definitionLength];
  if (head === PROMPT_PROPERTIES.FINAL_STEP) return 1;
  if (
    head === PROMPT_PROPERTIES.STEPS &&
    typeof path[definitionLength + 1] === "number"
  ) {
    return path[definitionLength + 2] === PROMPT_PROPERTIES.PARALLEL &&
      typeof path[definitionLength + 3] === "number"
      ? 4
      : 2;
  }
  return 0;
}

export interface WorkflowPathLocation {
  /**
   * Paths of the workflow definitions enclosing `path`, outermost first. The
   * first is always the file root (`[]`); each later one is the inline
   * `workflow` object of a `type: workflow` step or definition.
   */
  readonly definitions: readonly WorkflowPath[];
  /**
   * Length of the prefix of `path` that addresses a step slot of the innermost
   * definition, or the innermost definition itself when `path` does not enter
   * a step slot.
   */
  readonly stepLength: number;
}

/**
 * Walks the real instance path through the finite authored document, entering
 * an inline definition each time a `type: workflow` step (or definition) is
 * followed by its `workflow` key. Every iteration consumes segments, so nesting
 * of any depth terminates without reading the recursive schema.
 */
export function locateWorkflowPath(
  path: WorkflowPath,
  root: unknown
): WorkflowPathLocation {
  const definitions: WorkflowPath[] = [[]];
  let definitionLength = 0;
  for (;;) {
    const stepLength =
      definitionLength + stepSlotLength(path, definitionLength);
    if (
      path[stepLength] !== PROMPT_PROPERTIES.WORKFLOW_REF ||
      !isSubWorkflowNode(valueAt(root, path.slice(0, stepLength)))
    ) {
      return { definitions, stepLength };
    }
    definitionLength = stepLength + 1;
    definitions.push(path.slice(0, definitionLength));
  }
}

/**
 * True when `definition` has a queue of its own (`steps` or a `finalStep`), as
 * opposed to a shorthand definition that is one prompt or script step. Step
 * numbers and prior-context references inside a definition resolve against
 * that queue, so a shorthand one has nothing for them to address.
 */
export function hasLocalQueue(definition: unknown): boolean {
  return (
    isRecord(definition) &&
    (Array.isArray(definition[PROMPT_PROPERTIES.STEPS]) ||
      definition[PROMPT_PROPERTIES.FINAL_STEP] != null)
  );
}
