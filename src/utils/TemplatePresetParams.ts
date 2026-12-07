import { PROMPT_PROPERTIES } from "../types/DashboardConstants";
import {
  INLINE_BOUNDARY_KINDS,
  visitInlineDefinitionBoundaries,
} from "./InlineWorkflowDefinitionWalker";
import { isRecord } from "./JsonTypeGuards";

/**
 * Placeholder names a step preset declares as its own `params`, keyed by the
 * preset entry object. A preset is copied into steps when it is used, so a
 * `{name}` that names one of its params belongs to that insertion, never to
 * the template that authored the preset.
 */
export function collectStepPresetParams(
  document: unknown
): Map<object, ReadonlySet<string>> {
  const result = new Map<object, ReadonlySet<string>>();
  visitInlineDefinitionBoundaries(document, "", ({ node, kind }) => {
    if (kind !== INLINE_BOUNDARY_KINDS.DEFINITION) return;
    const presets = node[PROMPT_PROPERTIES.STEP_PRESETS];
    if (!isRecord(presets)) return;
    for (const entry of Object.values(presets)) {
      if (!isRecord(entry) || !isRecord(entry.params)) continue;
      const names = Object.keys(entry.params);
      if (names.length > 0) result.set(entry, new Set(names));
    }
  });
  return result;
}

/**
 * Rebuild a parsed template with every scalar string passed through `map`
 * (object keys are never touched). `map` also receives the placeholder names
 * the enclosing step preset declares as params, empty outside presets.
 */
export function mapTemplateScalars(
  document: unknown,
  map: (text: string, presetParams: ReadonlySet<string>) => string
): unknown {
  const presets = collectStepPresetParams(document);
  const none: ReadonlySet<string> = new Set();
  const walk = (value: unknown, params: ReadonlySet<string>): unknown => {
    if (typeof value === "string") return map(value, params);
    if (Array.isArray(value)) return value.map((entry) => walk(entry, params));
    if (value !== null && typeof value === "object") {
      const own = presets.get(value) ?? params;
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, walk(entry, own)])
      );
    }
    return value;
  };
  return walk(document, none);
}
