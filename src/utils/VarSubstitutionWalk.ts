/**
 * Walks `VAR_SUBSTITUTION_POLICY` entries over an object. `VarSubstitutor`
 * substitutes with it and the dashboard lists a step's variables with it, so
 * "which fields hold `{{name}}`" has one definition.
 *
 * Webview-safe: no Node imports (`VarSubstitutor` itself reaches `fs` through
 * schema validation).
 */
import { isRecord } from "./JsonTypeGuards";
import { findVariablePlaceholders } from "./VariablePlaceholders";
import {
  VAR_SUBSTITUTION_PATH_EACH_ITEM,
  VAR_SUBSTITUTION_PATH_EACH_KEY,
  VAR_SUBSTITUTION_POLICY,
  VAR_SUBSTITUTION_VIEWS,
  type VarSubstitutionPolicyEntry,
} from "./VarSubstitutionPolicy";
import { STEP_TYPES } from "../types/DashboardConstants";

/** Every policy entry, in table order. */
export const VAR_SUBSTITUTION_POLICY_ENTRIES: readonly VarSubstitutionPolicyEntry[] =
  Object.values(VAR_SUBSTITUTION_POLICY);

/** Maps one field's value (at `fieldPath`) to its replacement. */
export type VarSubstitutionFieldResolver = (
  value: unknown,
  fieldPath: string
) => unknown;

/**
 * Apply `resolve` to every value `entry.path` reaches in `target`, copying
 * only the objects on a changed path. Returns `target` itself when nothing
 * changes. `fieldPrefix` labels the paths handed to `resolve`.
 */
export function walkVarSubstitutionEntry(
  target: unknown,
  entry: VarSubstitutionPolicyEntry,
  resolve: VarSubstitutionFieldResolver,
  fieldPrefix = ""
): unknown {
  return walkPath(target, entry, 0, undefined, fieldPrefix, resolve);
}

function walkPath(
  node: unknown,
  entry: VarSubstitutionPolicyEntry,
  depth: number,
  owner: Record<string, unknown> | undefined,
  fieldPath: string,
  resolve: VarSubstitutionFieldResolver
): unknown {
  if (depth === entry.path.length) return resolve(node, fieldPath);
  const segment = entry.path[depth]!;
  if (segment === VAR_SUBSTITUTION_PATH_EACH_ITEM) {
    if (!Array.isArray(node)) return node;
    let copy: unknown[] | undefined;
    node.forEach((item: unknown, index) => {
      const next = walkPath(
        item,
        entry,
        depth + 1,
        undefined,
        `${fieldPath}[${index}]`,
        resolve
      );
      if (next === item) return;
      copy ??= [...node];
      copy[index] = next;
    });
    return copy ?? node;
  }
  if (!isRecord(node)) return node;
  let keys: string[];
  if (segment === VAR_SUBSTITUTION_PATH_EACH_KEY) {
    const literal = entry.literalKeysFrom
      ? owner?.[entry.literalKeysFrom]
      : undefined;
    const literalKeys = new Set(Array.isArray(literal) ? literal : []);
    keys = Object.keys(node).filter((key) => !literalKeys.has(key));
  } else {
    keys = Object.prototype.hasOwnProperty.call(node, segment) ? [segment] : [];
  }
  let copy: Record<string, unknown> | undefined;
  for (const key of keys) {
    const child = node[key];
    const next = walkPath(
      child,
      entry,
      depth + 1,
      node,
      fieldPath ? `${fieldPath}.${key}` : key,
      resolve
    );
    if (next === child) continue;
    copy ??= { ...node };
    copy[key] = next;
  }
  return copy ?? node;
}

/**
 * The `{{name}}` variables an authored step's own fields refer to, in policy
 * order then text order, each once. Only placeholders the engine would
 * substitute count (a fenced one in prompt text does not). Inherited workflow
 * values are not the step's, so they are not read; neither is an inline
 * child's definition, which is a scope of its own.
 */
export function stepVariableNames(step: unknown): string[] {
  if (!isRecord(step)) return [];
  const names = new Set<string>();
  const collect =
    (entry: VarSubstitutionPolicyEntry): VarSubstitutionFieldResolver =>
    (value) => {
      if (typeof value !== "string") return value;
      for (const placeholder of findVariablePlaceholders(
        value,
        entry.fencedCodeProtected
      )) {
        if (!placeholder.inFence) names.add(placeholder.name);
      }
      return value;
    };
  const isScript = step.type === STEP_TYPES.SCRIPT;
  for (const entry of VAR_SUBSTITUTION_POLICY_ENTRIES) {
    switch (entry.view) {
      // Resolved properties mirror the authored step's property fields.
      case VAR_SUBSTITUTION_VIEWS.STEP:
      case VAR_SUBSTITUTION_VIEWS.RESOLVED_PROPERTIES:
        walkVarSubstitutionEntry(step, entry, collect(entry));
        break;
      case VAR_SUBSTITUTION_VIEWS.SCRIPT_STEP:
        if (isScript) walkVarSubstitutionEntry(step, entry, collect(entry));
        break;
      case VAR_SUBSTITUTION_VIEWS.PROMPT_TEXT:
        if (!isScript) collect(entry)(step.prompt, "prompt");
        break;
      default:
        // Workflow-root and worktree views are not a step's fields.
        break;
    }
  }
  return [...names];
}
