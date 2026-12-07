/**
 * The `{name}`, `{file:name}` and `{text:name}` placeholder syntax shared by
 * workflow templates and step presets.
 *
 * Webview-safe: no Node imports. `TemplateManager` (templates) and
 * `StepPresetMaterializer` (presets) both delegate here, so a placeholder
 * means the same thing in both.
 */
import {
  RETRY_PROMPT_PLACEHOLDERS,
  TEMPLATE_VARIABLE_TYPES,
} from "../types/DashboardConstants";
import { quoteReferencePath } from "./ContextReferenceBuilder";

/** Matches one placeholder; `{{name}}` (a workflow variable) never matches. */
export const TEMPLATE_VARIABLE_PATTERN =
  /(?<!\{)\{(?:(file|text):)?([a-z][a-zA-Z0-9]*)\}(?!\})/g;

/** A legal step preset param name (`$defs/stepPreset` `params` keys). */
export const STEP_PRESET_PARAM_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Matches one step preset placeholder. A preset substitutes only the names it
 * declares, so its pattern accepts every legal param name
 * (`$defs/stepPreset` `params`), not only the narrower template variable form.
 */
export const STEP_PRESET_PARAM_PATTERN =
  /(?<!\{)\{(?:(file|text):)?([A-Za-z][A-Za-z0-9_]*)\}(?!\})/g;

/** One distinct placeholder name found in text, with its explicit type prefix. */
export interface TemplatePlaceholder {
  name: string;
  type?:
    typeof TEMPLATE_VARIABLE_TYPES.FILE | typeof TEMPLATE_VARIABLE_TYPES.TEXT;
}

/**
 * The distinct placeholder names in `content`, in order of first appearance.
 * Retry prompt placeholders (`{stdout}`, `{exitCode}`, ...) are not template
 * variables and are skipped. `pattern` defaults to the template form; step
 * presets pass `STEP_PRESET_PARAM_PATTERN`.
 */
export function extractTemplatePlaceholders(
  content: string,
  pattern: RegExp = TEMPLATE_VARIABLE_PATTERN
): TemplatePlaceholder[] {
  const reserved = new Set<string>(Object.values(RETRY_PROMPT_PLACEHOLDERS));
  const seen = new Set<string>();
  const found: TemplatePlaceholder[] = [];
  for (const match of content.matchAll(pattern)) {
    const [, typePrefix, name] = match;
    if (reserved.has(name) || seen.has(name)) continue;
    seen.add(name);
    found.push(
      typePrefix === TEMPLATE_VARIABLE_TYPES.FILE ||
        typePrefix === TEMPLATE_VARIABLE_TYPES.TEXT
        ? { name, type: typePrefix }
        : { name }
    );
  }
  return found;
}

/**
 * Replace placeholders in `content` with the matching entry of `variables`.
 * Only names `variables` holds as own properties are replaced; any other
 * placeholder stays as written. A non-empty value that directly follows `@`
 * is quoted as a file reference. `pattern` defaults to the template form;
 * step presets pass `STEP_PRESET_PARAM_PATTERN`.
 */
export function replaceTemplatePlaceholders(
  content: string,
  variables: Readonly<Record<string, string>>,
  pattern: RegExp = TEMPLATE_VARIABLE_PATTERN
): string {
  return content.replace(
    pattern,
    (placeholder, _typePrefix, name: string, offset: number) => {
      if (!Object.prototype.hasOwnProperty.call(variables, name)) {
        return placeholder;
      }
      const value = variables[name];
      if (value === undefined) return placeholder;
      return content[offset - 1] === "@" && value !== ""
        ? quoteReferencePath(value)
        : value;
    }
  );
}
