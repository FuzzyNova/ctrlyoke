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

/** One distinct placeholder name found in text, with its explicit type prefix. */
export interface TemplatePlaceholder {
  name: string;
  type?:
    typeof TEMPLATE_VARIABLE_TYPES.FILE | typeof TEMPLATE_VARIABLE_TYPES.TEXT;
}

/**
 * The distinct placeholder names in `content`, in order of first appearance.
 * Retry prompt placeholders (`{stdout}`, `{exitCode}`, ...) are not template
 * variables and are skipped.
 */
export function extractTemplatePlaceholders(
  content: string
): TemplatePlaceholder[] {
  const reserved = new Set<string>(Object.values(RETRY_PROMPT_PLACEHOLDERS));
  const seen = new Set<string>();
  const found: TemplatePlaceholder[] = [];
  for (const match of content.matchAll(TEMPLATE_VARIABLE_PATTERN)) {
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
 * is quoted as a file reference.
 */
export function replaceTemplatePlaceholders(
  content: string,
  variables: Readonly<Record<string, string>>
): string {
  return content.replace(
    TEMPLATE_VARIABLE_PATTERN,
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
