import { isRecord } from "../utils/JsonTypeGuards";
import {
  hasLocalQueue,
  isSubWorkflowNode,
  locateWorkflowPath,
  valueAt,
  type WorkflowPath,
} from "../utils/WorkflowDefinitionPath";
import {
  END_CONDITION_PROPERTIES,
  PROMPT_PROPERTIES,
  STEP_TYPES,
  WORKFLOW_HOOK_PROPERTIES,
  WORKFLOW_LOCATION_ROLES,
  WORKFLOW_OBJECT_KINDS,
  type WorkflowFileKind,
  type WorkflowLocationRole,
  type WorkflowObjectKind,
} from "../types/DashboardConstants";

export { valueAt, type WorkflowPath };

/** Half-open character offsets into the document text. */
export interface WorkflowTextRange {
  readonly start: number;
  readonly end: number;
}

export const YAML_SCALAR_STYLES = {
  PLAIN: "plain",
  SINGLE_QUOTED: "singleQuoted",
  DOUBLE_QUOTED: "doubleQuoted",
  BLOCK: "block",
} as const;
export type YamlScalarStyle =
  (typeof YAML_SCALAR_STYLES)[keyof typeof YAML_SCALAR_STYLES];

export interface WorkflowLocation {
  readonly kind: WorkflowFileKind;
  /** The node under the cursor; for a new key not yet typed, the owning object. */
  readonly path: WorkflowPath;
  readonly role: WorkflowLocationRole;
  /** The schema object that owns `key` (or the new key being typed). */
  readonly objectKind: WorkflowObjectKind;
  /** Nearest enclosing object key; the one being edited for KEY, the owner of the value otherwise. */
  readonly key?: string;
  /** Keys already present in the owning object, minus the key under the cursor. */
  readonly siblingKeys: readonly string[];
  /** Scalar content (inside quotes, after a block header); the body for markdown. */
  readonly valueRange?: WorkflowTextRange;
  /** The cursor is inside a JSON string literal, so inserted text must be escaped. */
  readonly jsonString?: boolean;
  readonly scalarStyle?: YamlScalarStyle;
  /** Inside a YAML flow collection (`{ ... }`, `[ ... ]`), where only single-line flow syntax is valid. */
  readonly inFlowCollection?: boolean;
  /**
   * Inside a sub-workflow step's inline `workflow` definition, at any depth.
   * It starts a new child run, so references here are local to it and never
   * reach the parent run.
   */
  readonly inlineDefinition?: boolean;
  /**
   * The innermost inline definition has a queue of its own (`steps` or
   * `finalStep`), so step numbers, sessions and `$previous`-style references
   * resolve against it. A shorthand definition (one prompt or script) has
   * none, and offers no step references.
   */
  readonly inlineQueue?: boolean;
}

/**
 * Which keys of which objects hold prompt or script text. Add a new
 * prompt-bearing field here and every consumer (completions, chips, lint) sees it.
 */
export const WORKFLOW_TEXT_FIELDS: readonly {
  readonly objectKind: WorkflowObjectKind;
  readonly key: string;
  readonly role: WorkflowLocationRole;
}[] = [
  ...[
    WORKFLOW_OBJECT_KINDS.WORKFLOW_ROOT,
    WORKFLOW_OBJECT_KINDS.INLINE_WORKFLOW,
    WORKFLOW_OBJECT_KINDS.PROMPT_STEP,
  ].map((objectKind) => ({
    objectKind,
    key: PROMPT_PROPERTIES.PROMPT,
    role: WORKFLOW_LOCATION_ROLES.PROMPT_TEXT,
  })),
  {
    objectKind: WORKFLOW_OBJECT_KINDS.END_CONDITION,
    key: END_CONDITION_PROPERTIES.RETRY_PROMPT,
    role: WORKFLOW_LOCATION_ROLES.PROMPT_TEXT,
  },
  {
    objectKind: WORKFLOW_OBJECT_KINDS.END_CONDITION,
    key: END_CONDITION_PROPERTIES.PASS_RETRY_PROMPT,
    role: WORKFLOW_LOCATION_ROLES.PROMPT_TEXT,
  },
  ...[
    WORKFLOW_OBJECT_KINDS.WORKFLOW_ROOT,
    WORKFLOW_OBJECT_KINDS.INLINE_WORKFLOW,
    WORKFLOW_OBJECT_KINDS.SCRIPT_STEP,
    WORKFLOW_OBJECT_KINDS.END_CONDITION,
    WORKFLOW_OBJECT_KINDS.PRE_CONDITION,
  ].map((objectKind) => ({
    objectKind,
    key: PROMPT_PROPERTIES.SCRIPT,
    role: WORKFLOW_LOCATION_ROLES.SCRIPT_TEXT,
  })),
  {
    objectKind: WORKFLOW_OBJECT_KINDS.HOOK,
    key: WORKFLOW_HOOK_PROPERTIES.COMMAND,
    role: WORKFLOW_LOCATION_ROLES.SCRIPT_TEXT,
  },
  ...[
    WORKFLOW_OBJECT_KINDS.WORKFLOW_ROOT,
    WORKFLOW_OBJECT_KINDS.INLINE_WORKFLOW,
    WORKFLOW_OBJECT_KINDS.SUB_WORKFLOW_STEP,
  ].map((objectKind) => ({
    objectKind,
    key: PROMPT_PROPERTIES.WORKFLOW_REF,
    role: WORKFLOW_LOCATION_ROLES.WORKFLOW_FILE_PATH,
  })),
];

/** The role of a scalar value under `key` of an `objectKind` object. */
export function getTextRole(
  objectKind: WorkflowObjectKind,
  key: string | undefined
): WorkflowLocationRole {
  return (
    WORKFLOW_TEXT_FIELDS.find(
      (field) => field.objectKind === objectKind && field.key === key
    )?.role ?? WORKFLOW_LOCATION_ROLES.VALUE
  );
}

/**
 * The path of the innermost inline sub-workflow definition `path` is in, if
 * any (D13). A definition is entered by a `type: workflow` step's (or
 * definition's) `workflow` key, at any nesting depth.
 */
export function getInlineDefinitionPath(
  path: WorkflowPath,
  root: unknown
): WorkflowPath | undefined {
  const { definitions } = locateWorkflowPath(path, root);
  return definitions.length > 1
    ? definitions[definitions.length - 1]
    : undefined;
}

const NESTED_OBJECT_KINDS: Readonly<Record<string, WorkflowObjectKind>> = {
  [PROMPT_PROPERTIES.END_CONDITION]: WORKFLOW_OBJECT_KINDS.END_CONDITION,
  [PROMPT_PROPERTIES.PRE_CONDITION]: WORKFLOW_OBJECT_KINDS.PRE_CONDITION,
  [PROMPT_PROPERTIES.TOOL_PERMISSIONS]: WORKFLOW_OBJECT_KINDS.TOOL_PERMISSIONS,
  [PROMPT_PROPERTIES.ERROR_BEHAVIOR]: WORKFLOW_OBJECT_KINDS.ERROR_BEHAVIOR,
};
/** Object-valued keys only a definition root (not a step) holds. */
const DEFINITION_OBJECT_KINDS: Readonly<Record<string, WorkflowObjectKind>> = {
  [PROMPT_PROPERTIES.WORKTREE]: WORKFLOW_OBJECT_KINDS.WORKTREE,
  [PROMPT_PROPERTIES.VARS]: WORKFLOW_OBJECT_KINDS.VARS,
};
/** A file root alone carries template metadata; an inline definition never does. */
const FILE_ROOT_OBJECT_KINDS: Readonly<Record<string, WorkflowObjectKind>> = {
  ...DEFINITION_OBJECT_KINDS,
  [PROMPT_PROPERTIES.TEMPLATE_META]: WORKFLOW_OBJECT_KINDS.TEMPLATE_META,
};

/**
 * Which schema object lives at `objectPath`, given the (possibly partial)
 * parsed document. The file root is the workflow root and a sub-workflow
 * step's inline `workflow` object, at any depth, is an inline workflow: a
 * definition with its own queue, final step and nested inline definitions. On
 * a step, `type: workflow` makes a sub-workflow step, `type: script`, or a
 * `script` without a `prompt`, makes a script step, and a `parallel` list
 * makes a group.
 */
export function classifyWorkflowObject(
  objectPath: WorkflowPath,
  root: unknown
): WorkflowObjectKind {
  const { definitions, stepLength } = locateWorkflowPath(objectPath, root);
  const definitionLength = definitions[definitions.length - 1].length;
  const inline = definitions.length > 1;
  const rest = objectPath.slice(stepLength);
  const isDefinitionRoot = stepLength === definitionLength;
  if (rest.length === 0) {
    // The root stays the root even in a single-step script workflow: it still
    // allows root-only keys (`worktree`, `maxSteps`) that a script step forbids.
    if (isDefinitionRoot) {
      return inline
        ? WORKFLOW_OBJECT_KINDS.INLINE_WORKFLOW
        : WORKFLOW_OBJECT_KINDS.WORKFLOW_ROOT;
    }
    const fields = valueAt(root, objectPath);
    const step = isRecord(fields) ? fields : {};
    if (
      stepLength - definitionLength === 2 &&
      step[PROMPT_PROPERTIES.PARALLEL] !== undefined
    ) {
      return WORKFLOW_OBJECT_KINDS.PARALLEL_GROUP;
    }
    if (isSubWorkflowNode(step)) return WORKFLOW_OBJECT_KINDS.SUB_WORKFLOW_STEP;
    const isScript =
      step[PROMPT_PROPERTIES.STEP_TYPE] === STEP_TYPES.SCRIPT ||
      (step[PROMPT_PROPERTIES.STEP_TYPE] === undefined &&
        step[PROMPT_PROPERTIES.SCRIPT] !== undefined &&
        step[PROMPT_PROPERTIES.PROMPT] === undefined);
    return isScript
      ? WORKFLOW_OBJECT_KINDS.SCRIPT_STEP
      : WORKFLOW_OBJECT_KINDS.PROMPT_STEP;
  }
  // A sub-workflow step's only object-valued key is its inline `workflow`,
  // which `locateWorkflowPath` already treated as a definition.
  if (
    !isDefinitionRoot &&
    isSubWorkflowNode(valueAt(root, objectPath.slice(0, stepLength)))
  ) {
    return WORKFLOW_OBJECT_KINDS.UNKNOWN;
  }
  const head = String(rest[0]);
  if (rest.length === 1) {
    return (
      NESTED_OBJECT_KINDS[head] ??
      (isDefinitionRoot
        ? (inline ? DEFINITION_OBJECT_KINDS : FILE_ROOT_OBJECT_KINDS)[head]
        : undefined) ??
      WORKFLOW_OBJECT_KINDS.UNKNOWN
    );
  }
  if (
    rest.length === 2 &&
    head === PROMPT_PROPERTIES.HOOKS &&
    typeof rest[1] === "number"
  ) {
    return WORKFLOW_OBJECT_KINDS.HOOK;
  }
  return WORKFLOW_OBJECT_KINDS.UNKNOWN;
}

/** Keys of the object at `objectPath`, for `siblingKeys`. */
function getObjectKeys(objectPath: WorkflowPath, root: unknown): string[] {
  const node = valueAt(root, objectPath);
  return isRecord(node) ? Object.keys(node) : [];
}

/** Offset of the line break ending the line that holds `offset` (or the text end). */
export function lineEndFrom(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end < 0 ? text.length : end;
}

/** Splits a value path at its nearest object key: `steps,0,skills,1` -> owner `steps,0`, key `skills`. */
export function splitValuePath(path: WorkflowPath): {
  ownerPath: WorkflowPath;
  key?: string;
} {
  for (let index = path.length - 1; index >= 0; index--) {
    const segment = path[index];
    if (typeof segment === "string") {
      return { ownerPath: path.slice(0, index), key: segment };
    }
  }
  return { ownerPath: [] };
}

export interface WorkflowLocationInput {
  readonly kind: WorkflowFileKind;
  /** The partially parsed document, used to classify objects and list keys. */
  readonly root: unknown;
  readonly ownerPath: WorkflowPath;
  readonly key?: string;
  /** The cursor is on a key (existing, partial, or a new one in `ownerPath`). */
  readonly isKey: boolean;
  /** Full path of the value, when it is not simply `ownerPath + key` (list items). */
  readonly valuePath?: WorkflowPath;
  /** The value is a string or still empty, so it can hold prompt or script text. */
  readonly textCapable?: boolean;
  readonly valueRange?: WorkflowTextRange;
  readonly jsonString?: boolean;
  readonly scalarStyle?: YamlScalarStyle;
  readonly inFlowCollection?: boolean;
  /** Overrides the derived role, e.g. NONE for a comment. */
  readonly role?: WorkflowLocationRole;
}

/** The one place a `WorkflowLocation` is assembled, so every format agrees. */
export function buildWorkflowLocation(
  input: WorkflowLocationInput
): WorkflowLocation {
  const objectKind = classifyWorkflowObject(input.ownerPath, input.root);
  const inlineDefinitionPath = getInlineDefinitionPath(
    input.ownerPath,
    input.root
  );
  const role =
    input.role ??
    (input.isKey
      ? WORKFLOW_LOCATION_ROLES.KEY
      : input.textCapable
        ? getTextRole(objectKind, input.key)
        : WORKFLOW_LOCATION_ROLES.VALUE);
  const path =
    input.isKey || input.key === undefined
      ? input.key === undefined
        ? input.ownerPath
        : [...input.ownerPath, input.key]
      : (input.valuePath ?? [...input.ownerPath, input.key]);
  return {
    kind: input.kind,
    path,
    role,
    objectKind,
    key: input.key,
    siblingKeys: getObjectKeys(input.ownerPath, input.root).filter(
      (sibling) => !(input.isKey && sibling === input.key)
    ),
    valueRange: input.valueRange,
    jsonString: input.jsonString,
    scalarStyle: input.scalarStyle,
    inFlowCollection: input.inFlowCollection || undefined,
    inlineDefinition: inlineDefinitionPath !== undefined || undefined,
    inlineQueue:
      (inlineDefinitionPath !== undefined &&
        hasLocalQueue(valueAt(input.root, inlineDefinitionPath))) ||
      undefined,
  };
}
