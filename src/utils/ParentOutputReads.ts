import {
  isParentPriorContext,
  isPromptStep,
  type PromptFile,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  getPromptReferenceTexts,
  isParentPriorContextRef,
  parseInlinePriorContextRefs,
} from "./FileReferenceParser";

/**
 * What one step reads from its parent workflow's output: its
 * `priorContext: { parent }` and every `$parent:…` token in its prompt and
 * retry prompts. Empty for a script step and for a step that reads none.
 */
export function stepParentOutputReads(step: WorkflowStep): string[] {
  if (!isPromptStep(step)) return [];
  return [
    ...(isParentPriorContext(step.priorContext)
      ? [`priorContext: ${JSON.stringify(step.priorContext)}`]
      : []),
    ...getPromptReferenceTexts(step).flatMap((text) =>
      parseInlinePriorContextRefs(text)
        .filter((match) => isParentPriorContextRef(match.ref))
        .map((match) => match.token)
    ),
  ];
}

/** A step (or the workflow itself) of a definition and what it reads from the parent. */
export interface ParentOutputRead {
  /** "Workflow", "Step 2" (1-based) or "Final step". */
  label: string;
  reads: string[];
}

/**
 * Every place a definition reads its parent's output, in step order. A
 * definition nested inside one of its steps owns its own `$parent:`
 * references (they read this definition, not the outer one) and is not
 * scanned.
 */
export function findParentOutputReads(
  definition: Pick<PromptFile, "steps" | "finalStep" | "priorContext">
): ParentOutputRead[] {
  const found: ParentOutputRead[] = [];
  const add = (label: string, reads: string[]) => {
    if (reads.length > 0) found.push({ label, reads });
  };
  if (isParentPriorContext(definition.priorContext)) {
    add("Workflow", [
      `priorContext: ${JSON.stringify(definition.priorContext)}`,
    ]);
  }
  (definition.steps ?? []).forEach((step, index) =>
    add(`Step ${index + 1}`, stepParentOutputReads(step))
  );
  if (definition.finalStep) {
    add("Final step", stepParentOutputReads(definition.finalStep));
  }
  return found;
}
