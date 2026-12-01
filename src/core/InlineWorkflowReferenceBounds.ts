/**
 * Sequential reference bounds for an inline workflow definition judged as a
 * run of its own: step numbers are local to it, counted in normalized queue
 * order (a parallel group's members occupy individual positions, the count the
 * editor completions use). The parallel-sibling rule stays in
 * `ParallelGroupTopology`; this adds what it lacks, that a step may only read
 * steps before it.
 *
 * Only a step's own `priorContext`, `sessionId` and prompt references are
 * judged. A workflow-level default applies to steps that have no prior output
 * and is tolerated there, so it is never rejected for also reaching step 1.
 */
import {
  isParentPriorContext,
  isParentRunPriorContext,
  isParentRunSessionId,
  isPromptStep,
  type ParallelGroupDefinition,
  type PromptStep,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  END_CONDITION_PROPERTIES,
  FINAL_STEP_PHASES,
  INLINE_WORKFLOW_BOUNDARY_MESSAGES,
  INLINE_WORKFLOW_PARENT_REFERENCE_MESSAGES,
  INLINE_WORKFLOW_REFERENCE_MESSAGES,
  PRIOR_CONTEXT_KEYWORDS,
  PRIOR_CONTEXT_REFERENCE_KINDS,
  PROMPT_PROPERTIES,
} from "../types/DashboardConstants";
import {
  isLocalPriorContextRef,
  isParentPriorContextRef,
  parseInlinePriorContextRefs,
  type InlinePriorContextRef,
} from "../utils/FileReferenceParser";
import { isRecord } from "../utils/JsonTypeGuards";

export interface InlineReferenceBoundIssue {
  /** JSON pointer of the offending field. */
  readonly pointer: string;
  /** Starts with the step it belongs to (`Step 2:`, `Final step:`), or none for a single-step definition. */
  readonly message: string;
  /** False for a single-step definition, whose message is about the definition itself. */
  readonly stepScoped: boolean;
}

/**
 * Where the step that launches an inline definition sits in its own (parent)
 * workflow, which bounds the `$parent:step:N` references inside it. It is
 * judged at the parent's dispatch of the launching step: a step of the parent
 * is earlier only if it finished before that.
 */
export interface InlineParentPosition {
  /** Parent steps that finished before the launching step (or its group) starts. */
  readonly before: number;
  /** 1-based numbers of every member of the launcher's own parallel group, itself included. */
  readonly groupMembers: readonly number[];
  /** A final-step launcher: appended steps extend the numbering, so there is no upper bound. */
  readonly isFinal: boolean;
}

/** The parent position of the flat step at `index`, given the parent's parallel groups. */
export function inlineParentPositionAt(
  index: number,
  parallelGroups: ReadonlyArray<
    Pick<ParallelGroupDefinition, "startIndex" | "endIndex">
  > = []
): InlineParentPosition {
  const group = parallelGroups.find(
    (candidate) => index >= candidate.startIndex && index <= candidate.endIndex
  );
  if (!group) return { before: index, groupMembers: [], isFinal: false };
  return {
    before: group.startIndex,
    groupMembers: Array.from(
      { length: group.endIndex - group.startIndex + 1 },
      (_, offset) => group.startIndex + offset + 1
    ),
    isFinal: false,
  };
}

/** The parent position of a final-step launcher in a parent queue of `queueLength` steps. */
export function inlineFinalParentPosition(
  queueLength: number
): InlineParentPosition {
  return { before: queueLength, groupMembers: [], isFinal: true };
}

export interface InlineReferenceBoundsInput {
  readonly steps: readonly WorkflowStep[];
  readonly finalStep?: WorkflowStep | null;
  readonly parallelGroups?: readonly ParallelGroupDefinition[];
  /** Authored pointer of each flat step, in queue order. */
  readonly stepPointers: readonly string[];
  readonly finalStepPointer: string;
  /** A lone prompt or script step, whose every local prior-output reference is an error. */
  readonly singleStep: boolean;
  /** Where the launching step sits in the parent, when the parent is known; unset skips the `$parent:step:N` check. */
  readonly parentPosition?: InlineParentPosition;
}

const REFERENCE_KINDS = {
  /** `$previous`, `priorContext: previous`, `{ previous: N }`. */
  PREVIOUS: "previous",
  ALL: "all",
  /** Explicit step numbers: `$step:N`, `priorContext: [N]`, `sessionId: N`. */
  STEPS: "steps",
  /** An earlier final-step pass. */
  FINAL_PASS: "finalPass",
} as const;

type ReferenceKind = (typeof REFERENCE_KINDS)[keyof typeof REFERENCE_KINDS];

interface StepReference {
  readonly kind: ReferenceKind;
  readonly numbers: readonly number[];
  /** The reference as the author wrote it. */
  readonly text: string;
  readonly pointer: string;
}

/** The step reference a prompt token makes, or undefined for an unrelated token. */
function promptReferenceKind(
  ref: InlinePriorContextRef
): ReferenceKind | undefined {
  switch (ref.kind) {
    case PRIOR_CONTEXT_REFERENCE_KINDS.PREVIOUS:
      return REFERENCE_KINDS.PREVIOUS;
    case PRIOR_CONTEXT_REFERENCE_KINDS.ALL:
      return REFERENCE_KINDS.ALL;
    case PRIOR_CONTEXT_REFERENCE_KINDS.STEP:
      return REFERENCE_KINDS.STEPS;
    case PRIOR_CONTEXT_REFERENCE_KINDS.FINAL_STEP:
    case PRIOR_CONTEXT_REFERENCE_KINDS.ALL_FINAL_STEP:
      return REFERENCE_KINDS.FINAL_PASS;
    default:
      return undefined;
  }
}

function priorContextReference(
  value: unknown,
  pointer: string
): StepReference | undefined {
  const text = `priorContext: ${JSON.stringify(value)}`;
  const make = (kind: ReferenceKind, numbers: readonly number[] = []) => ({
    kind,
    numbers,
    text,
    pointer,
  });
  if (Array.isArray(value)) {
    return make(
      REFERENCE_KINDS.STEPS,
      value.filter((entry): entry is number => typeof entry === "number")
    );
  }
  if (value === PRIOR_CONTEXT_KEYWORDS.PREVIOUS) {
    return make(REFERENCE_KINDS.PREVIOUS);
  }
  if (value === PRIOR_CONTEXT_KEYWORDS.ALL) return make(REFERENCE_KINDS.ALL);
  if (
    value === PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL ||
    value === PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_PREVIOUS
  ) {
    return make(REFERENCE_KINDS.FINAL_PASS);
  }
  // `{ previous: N }` asks for the last N outputs.
  if (isRecord(value) && "previous" in value) {
    return make(REFERENCE_KINDS.PREVIOUS);
  }
  return undefined;
}

/** The prompt-bearing text fields, each with the pointer suffix that reaches it. */
function promptTextFields(
  step: PromptStep
): Array<{ text: unknown; pointer: string }> {
  const retry = `/${PROMPT_PROPERTIES.END_CONDITION}`;
  return [
    { text: step.prompt, pointer: `/${PROMPT_PROPERTIES.PROMPT}` },
    {
      text: step.endCondition?.retryPrompt,
      pointer: `${retry}/${END_CONDITION_PROPERTIES.RETRY_PROMPT}`,
    },
    {
      text: step.endCondition?.passRetryPrompt,
      pointer: `${retry}/${END_CONDITION_PROPERTIES.PASS_RETRY_PROMPT}`,
    },
  ];
}

function collectStepReferences(
  step: PromptStep,
  stepPointer: string
): StepReference[] {
  const references: StepReference[] = [];
  const priorContext = priorContextReference(
    step.priorContext,
    `${stepPointer}/${PROMPT_PROPERTIES.PRIOR_CONTEXT}`
  );
  if (priorContext) references.push(priorContext);
  const sessionPointer = `${stepPointer}/${PROMPT_PROPERTIES.SESSION_ID}`;
  if (typeof step.sessionId === "number") {
    references.push({
      kind: REFERENCE_KINDS.STEPS,
      numbers: [step.sessionId],
      text: `sessionId: ${step.sessionId}`,
      pointer: sessionPointer,
    });
  } else if (step.sessionId === FINAL_STEP_PHASES.FINAL_STEP) {
    references.push({
      kind: REFERENCE_KINDS.FINAL_PASS,
      numbers: [],
      text: `sessionId: ${step.sessionId}`,
      pointer: sessionPointer,
    });
  }
  for (const { text, pointer } of promptTextFields(step)) {
    if (typeof text !== "string") continue;
    for (const match of parseInlinePriorContextRefs(text)) {
      // A `$parent:` token reads the parent's steps, judged separately.
      if (!isLocalPriorContextRef(match.ref)) continue;
      const kind = promptReferenceKind(match.ref);
      if (!kind) continue;
      references.push({
        kind,
        numbers:
          match.ref.kind === PRIOR_CONTEXT_REFERENCE_KINDS.STEP
            ? match.ref.indices
            : [],
        text: match.token,
        pointer: `${stepPointer}${pointer}`,
      });
    }
  }
  return references;
}

/** A parent step a step of the definition names explicitly. */
interface ParentStepReference {
  readonly numbers: readonly number[];
  readonly text: string;
  readonly pointer: string;
}

/** `$parent:step:N` tokens and `priorContext: { parent: [N] }`; the relative and final-pass forms need no bound. */
function collectParentStepReferences(
  step: PromptStep,
  stepPointer: string
): ParentStepReference[] {
  const references: ParentStepReference[] = [];
  if (isParentPriorContext(step.priorContext)) {
    const selector = step.priorContext.parent;
    if (Array.isArray(selector)) {
      references.push({
        numbers: selector,
        text: `priorContext: ${JSON.stringify(step.priorContext)}`,
        pointer: `${stepPointer}/${PROMPT_PROPERTIES.PRIOR_CONTEXT}`,
      });
    }
  }
  for (const { text, pointer } of promptTextFields(step)) {
    if (typeof text !== "string") continue;
    for (const match of parseInlinePriorContextRefs(text)) {
      if (
        isParentPriorContextRef(match.ref) &&
        match.ref.kind === PRIOR_CONTEXT_REFERENCE_KINDS.STEP
      ) {
        references.push({
          numbers: match.ref.indices,
          text: match.token,
          pointer: `${stepPointer}${pointer}`,
        });
      }
    }
  }
  return references;
}

/** What is wrong with the parent step numbers a reference names, or undefined when they can resolve. */
function parentReferenceProblem(
  numbers: readonly number[],
  position: InlineParentPosition
): string | undefined {
  const messages = INLINE_WORKFLOW_PARENT_REFERENCE_MESSAGES;
  const { before, groupMembers, isFinal } = position;
  const outOfRange = numbers.filter(
    (number) => number < 1 || (!isFinal && number > before)
  );
  if (outOfRange.length === 0) return undefined;
  if (outOfRange.some((number) => groupMembers.includes(number))) {
    return messages.IN_OWN_GROUP;
  }
  if (before === 0)
    return `${messages.STEP_NOT_EARLIER} (${messages.NO_EARLIER_STEP})`;
  const available =
    before === 1
      ? messages.ONLY_STEP_BEFORE
      : messages.STEPS_BEFORE.replace("{count}", String(before));
  return `${messages.STEP_NOT_EARLIER} (${available})`;
}

/**
 * Today's rule for a lone prompt or script step, kept as it was: one finding
 * per field that selects prior output, because nothing precedes the step. Each
 * points at the definition, as before.
 */
function singleStepIssues(
  step: WorkflowStep,
  stepPointer: string,
  parentPosition?: InlineParentPosition
): InlineReferenceBoundIssue[] {
  if (!isPromptStep(step)) return [];
  const prefix = INLINE_WORKFLOW_BOUNDARY_MESSAGES.PREFIX;
  const issue = (message: string): InlineReferenceBoundIssue => ({
    pointer: stepPointer,
    message: `${prefix}; ${message}`,
    stepScoped: false,
  });
  const issues: InlineReferenceBoundIssue[] = [];
  if (isParentRunSessionId(step.sessionId)) {
    issues.push(issue(INLINE_WORKFLOW_BOUNDARY_MESSAGES.SESSION_ID));
  }
  if (isParentRunPriorContext(step.priorContext)) {
    issues.push(issue(INLINE_WORKFLOW_BOUNDARY_MESSAGES.PRIOR_CONTEXT));
  }
  // A script step has no prompt text, so only a prompt step can carry one.
  const hasPromptReferences = promptTextFields(step).some(
    ({ text }) =>
      typeof text === "string" &&
      parseInlinePriorContextRefs(text).some((match) =>
        isLocalPriorContextRef(match.ref)
      )
  );
  if (hasPromptReferences) {
    issues.push(issue(INLINE_WORKFLOW_BOUNDARY_MESSAGES.PROMPT_REFERENCES));
  }
  if (parentPosition) {
    for (const reference of collectParentStepReferences(step, stepPointer)) {
      const problem = parentReferenceProblem(reference.numbers, parentPosition);
      if (problem) {
        issues.push({
          pointer: reference.pointer,
          message: `${reference.text} ${problem}`,
          stepScoped: false,
        });
      }
    }
  }
  return issues;
}

interface StepPosition {
  /** Steps that finished before this one starts. */
  readonly before: number;
  /** 1-based numbers of the other members of this step's parallel group. */
  readonly siblings: readonly number[];
  readonly isFinal: boolean;
}

function describeAvailable(before: number): string {
  return before === 1
    ? INLINE_WORKFLOW_REFERENCE_MESSAGES.ONLY_STEP_BEFORE
    : INLINE_WORKFLOW_REFERENCE_MESSAGES.STEPS_BEFORE.replace(
        "{count}",
        String(before)
      );
}

/** What is wrong with `reference` at `position`, or undefined when it can resolve. */
function referenceProblem(
  reference: StepReference,
  position: StepPosition
): string | undefined {
  const { before, siblings, isFinal } = position;
  const messages = INLINE_WORKFLOW_REFERENCE_MESSAGES;
  if (reference.kind === REFERENCE_KINDS.FINAL_PASS) {
    return isFinal ? undefined : messages.FINAL_PASS_ONLY;
  }
  if (before === 0 && reference.kind !== REFERENCE_KINDS.STEPS) {
    return messages.NO_EARLIER_STEP;
  }
  if (reference.kind !== REFERENCE_KINDS.STEPS) return undefined;
  const outOfRange = reference.numbers.filter(
    // Appended steps extend the numbering before a later final-step pass, so
    // the final step has no upper bound. A sibling is the topology rule's.
    (number) =>
      number < 1 || (!isFinal && number > before && !siblings.includes(number))
  );
  if (outOfRange.length === 0) return undefined;
  if (before === 0 && !isFinal) return messages.NO_EARLIER_STEP;
  return isFinal
    ? messages.STEP_NOT_EARLIER
    : `${messages.STEP_NOT_EARLIER} (${describeAvailable(before)})`;
}

/**
 * Reference-bound findings for an inline definition's normalized steps, in
 * queue order and then the final step.
 */
export function getInlineReferenceBoundIssues(
  input: InlineReferenceBoundsInput
): InlineReferenceBoundIssue[] {
  const { steps, finalStep, stepPointers, singleStep, parentPosition } = input;
  if (singleStep) {
    return steps.flatMap((step, index) =>
      singleStepIssues(step, stepPointers[index] ?? "", parentPosition)
    );
  }
  const issues: InlineReferenceBoundIssue[] = [];
  const check = (
    step: WorkflowStep | null | undefined,
    stepPointer: string,
    locator: string,
    position: StepPosition
  ) => {
    if (!step || !isPromptStep(step)) return;
    for (const reference of collectStepReferences(step, stepPointer)) {
      const problem = referenceProblem(reference, position);
      if (!problem) continue;
      issues.push({
        pointer: reference.pointer,
        message: `${locator}: ${reference.text} ${problem}`,
        stepScoped: true,
      });
    }
    if (!parentPosition) return;
    for (const reference of collectParentStepReferences(step, stepPointer)) {
      const problem = parentReferenceProblem(reference.numbers, parentPosition);
      if (!problem) continue;
      issues.push({
        pointer: reference.pointer,
        message: `${locator}: ${reference.text} ${problem}`,
        stepScoped: true,
      });
    }
  };
  steps.forEach((step, index) => {
    const group = input.parallelGroups?.find(
      (candidate) =>
        index >= candidate.startIndex && index <= candidate.endIndex
    );
    const first = group?.startIndex ?? index;
    const siblings = group
      ? Array.from(
          { length: group.endIndex - group.startIndex + 1 },
          (_, offset) => group.startIndex + offset + 1
        ).filter((number) => number !== index + 1)
      : [];
    check(step, stepPointers[index] ?? "", `Step ${index + 1}`, {
      before: first,
      siblings,
      isFinal: false,
    });
  });
  check(finalStep, input.finalStepPointer, "Final step", {
    before: steps.length,
    siblings: [],
    isFinal: true,
  });
  return issues;
}
