/**
 * Author-only enforcement for reading the parent workflow's output.
 *
 * `$parent:…` tokens and `priorContext: { parent }` are an author's tool: the
 * MCP server accepts prompt and retry text from a running agent, so it must not
 * let that agent reach into the parent run. There is no persisted origin
 * marker; the MCP boundary compares what the agent supplies with what the step
 * already holds. Only a step's own prompt and retry text is scanned, so a
 * `$parent:` inside `@file`-attached content or a `{{var}}` is never seen here.
 *
 * Pure and `vscode`-free: `mcp-server.ts` imports it.
 */
import { isParentPriorContext } from "../types/CtrlYokeTypes";
import {
  formatInlinePriorContextBody,
  isParentPriorContextRef,
  parseInlinePriorContextRefs,
} from "./FileReferenceParser";

/**
 * The step fields this guard reads, from an agent's input or an existing step.
 * Conditions are `unknown` because the two shapes (a preset use and an
 * authored condition) share only the retry-text and `params` keys read here.
 */
export interface ParentReferenceSource {
  prompt?: string;
  endCondition?: unknown;
  preCondition?: unknown;
  priorContext?: unknown;
}

const CONDITION_TEXT_KEYS = ["retryPrompt", "passRetryPrompt"] as const;

/**
 * Canonical selector of each `$parent:…` read in `text`, one entry per
 * occurrence. Tokens inside code are literal and not counted.
 */
export function parentSelectorsInText(text: string): string[] {
  return parseInlinePriorContextRefs(text)
    .filter((match) => isParentPriorContextRef(match.ref))
    .map((match) => `$${formatInlinePriorContextBody(match.ref)}`);
}

/** Every string a condition can carry that reaches a prompt: its retry text and its `params`. */
function conditionTexts(condition: unknown): unknown[] {
  if (typeof condition !== "object" || condition === null) return [];
  const fields = condition as Record<string, unknown>;
  const params = fields.params;
  return [
    ...CONDITION_TEXT_KEYS.map((key) => fields[key]),
    ...(typeof params === "object" && params !== null
      ? Object.values(params)
      : []),
  ];
}

/** The parent selectors a step's text fields and `priorContext` carry. */
export function parentSelectorsInStep(source: ParentReferenceSource): string[] {
  const texts = [
    source.prompt,
    ...conditionTexts(source.endCondition),
    ...conditionTexts(source.preCondition),
  ];
  return [
    ...texts.flatMap((text) =>
      typeof text === "string" ? parentSelectorsInText(text) : []
    ),
    ...(isParentPriorContext(source.priorContext)
      ? [`priorContext:${JSON.stringify(source.priorContext)}`]
      : []),
  ];
}

/** The selectors in `supplied` that `existing` does not already hold, compared as multisets. */
export function addedParentSelectors(
  existing: readonly string[],
  supplied: readonly string[]
): string[] {
  const remaining = new Map<string, number>();
  for (const selector of existing) {
    remaining.set(selector, (remaining.get(selector) ?? 0) + 1);
  }
  const added: string[] = [];
  for (const selector of supplied) {
    const left = remaining.get(selector) ?? 0;
    if (left > 0) remaining.set(selector, left - 1);
    else added.push(selector);
  }
  return added;
}

export const PARENT_REFERENCE_AUTHOR_ONLY_MESSAGE =
  "reading the parent workflow's output ($parent: references and priorContext: { parent }) is set by the workflow author, not through this tool";

/**
 * Refuse a tool call that adds a parent read. `existing` is the step being
 * edited, whose own selectors may be kept verbatim; omit it for a new step.
 */
export function assertNoAddedParentReads(
  toolName: string,
  supplied: ParentReferenceSource,
  existing?: ParentReferenceSource
): void {
  const added = addedParentSelectors(
    existing ? parentSelectorsInStep(existing) : [],
    parentSelectorsInStep(supplied)
  );
  if (added.length > 0) {
    throw new Error(
      `${toolName}: ${PARENT_REFERENCE_AUTHOR_ONLY_MESSAGE} (${[...new Set(added)].join(", ")}), so nothing was changed.`
    );
  }
}
