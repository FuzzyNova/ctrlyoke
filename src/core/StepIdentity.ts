// The dashboard bundles this module, so it uses the global Web Crypto
// `crypto.randomUUID()` (Node 22+ and browsers) rather than importing "crypto".
import type {
  InlinePath,
  ParallelGroupDefinition,
  WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  STEP_KEY_FORMAT,
} from "../types/DashboardConstants";
import { hasStarted } from "../utils/StepStatusDerivation";

/** Shared mutation diagnostics so every workflow mutation path reports the same policy. */
export const STEP_MUTATION_ERROR_MESSAGES = {
  // Said of a settled run and of a failed or skipped step too, so it must not
  // claim the workflow is running or that the step completed.
  completed: (operation: string) =>
    `Cannot ${operation} a step that has already run`,
  started: (operation: string) =>
    `Cannot ${operation} the currently executing step: the step has already started`,
  shiftedStartedStep: (operation: string, stepId: string) =>
    `Cannot ${operation} the started step ${stepId}: started step positions must remain fixed`,
} as const;

/** Reject a direct mutation of a step that has already entered execution. */
export function assertStepMutable(
  step: WorkflowStep | undefined,
  operation: string,
  position?: "completedPrefix"
): void {
  if (!hasStarted(step)) {
    return;
  }
  throw new Error(
    position === "completedPrefix" || step?._runtime?.completedAt !== undefined
      ? STEP_MUTATION_ERROR_MESSAGES.completed(operation)
      : STEP_MUTATION_ERROR_MESSAGES.started(operation)
  );
}

/**
 * Started steps are absolute-index anchors. Definition edits may change the
 * pending topology, but may never move, remove, or replace an anchor at a
 * different position.
 */
export function assertStartedStepPositionsPreserved(
  before: readonly WorkflowStep[],
  after: readonly WorkflowStep[],
  operation: string
): void {
  for (const [index, step] of before.entries()) {
    if (!hasStarted(step)) {
      continue;
    }
    const stepId = step._runtime?.stepId;
    const preserved =
      stepId !== undefined && stepId.length > 0
        ? after[index]?._runtime?.stepId === stepId
        : after[index] === step;
    if (!preserved) {
      throw new Error(
        step._runtime?.completedAt !== undefined
          ? STEP_MUTATION_ERROR_MESSAGES.completed(operation)
          : stepId === undefined
            ? STEP_MUTATION_ERROR_MESSAGES.started(operation)
            : STEP_MUTATION_ERROR_MESSAGES.shiftedStartedStep(operation, stepId)
      );
    }
  }
}

/** Generate a step identity that is not already in the supplied set. */
function generateStepId(existingIds: ReadonlySet<string> = new Set()): string {
  let stepId = crypto.randomUUID();
  while (existingIds.has(stepId)) {
    stepId = crypto.randomUUID();
  }
  return stepId;
}

/**
 * Validate the identities present in a step array. Missing IDs are permitted
 * for backwards-compatible reads; `ensureStepIds` makes a working run complete.
 */
export function validateUniqueStepIds(steps: readonly WorkflowStep[]): void {
  const seen = new Set<string>();
  for (const [index, step] of steps.entries()) {
    const stepId = step._runtime?.stepId;
    if (stepId === undefined || stepId.length === 0) {
      continue;
    }
    if (seen.has(stepId)) {
      throw new Error(`Duplicate stepId "${stepId}" at index ${index}`);
    }
    seen.add(stepId);
  }
}

/** Ensure every queue step has an identity while preserving existing metadata. */
export function ensureStepIds(
  steps: readonly WorkflowStep[],
  fallbackSteps?: readonly WorkflowStep[]
): WorkflowStep[] {
  validateUniqueStepIds(steps);
  const usedIds = new Set<string>(
    steps
      .map((step) => step._runtime?.stepId)
      .filter(
        (stepId): stepId is string => stepId !== undefined && stepId.length > 0
      )
  );
  const identified = steps.map((step, index) => {
    const existingId = step._runtime?.stepId;
    if (existingId !== undefined && existingId.length > 0) {
      return step;
    }

    const fallbackId = fallbackSteps?.[index]?._runtime?.stepId;
    const stepId =
      fallbackId !== undefined && !usedIds.has(fallbackId)
        ? fallbackId
        : generateStepId(usedIds);
    usedIds.add(stepId);
    return {
      ...step,
      _runtime: {
        ...step._runtime,
        stepId,
      },
    };
  });

  validateUniqueStepIds(identified);
  return identified;
}

/**
 * Positional IDs for a definition's queue steps: `p<n>` for the n-th queue
 * position (1-based; a parallel group is one position) and `p<n>.<m>` for the
 * m-th member of the group at position n. They depend only on the definition,
 * so the same definition gets the same IDs on every launch, and they can never
 * equal a minted UUID.
 */
export function positionalStepIds(
  stepCount: number,
  parallelGroups: readonly Pick<
    ParallelGroupDefinition,
    "startIndex" | "endIndex"
  >[] = []
): string[] {
  const { POSITIONAL_PREFIX: prefix, GROUP_MEMBER_SEPARATOR: separator } =
    STEP_KEY_FORMAT;
  const ids: string[] = [];
  const groups = [...parallelGroups].sort(
    (a, b) => a.startIndex - b.startIndex
  );
  let position = 0;
  for (let index = 0; index < stepCount; index++) {
    const group = groups.find(
      (candidate) =>
        index >= candidate.startIndex && index <= candidate.endIndex
    );
    if (!group) {
      position += 1;
      ids.push(`${prefix}${position}`);
      continue;
    }
    if (index === group.startIndex) position += 1;
    ids.push(`${prefix}${position}${separator}${index - group.startIndex + 1}`);
  }
  return ids;
}

/**
 * `file` with its queue steps carrying positional IDs (see
 * {@link positionalStepIds}). Returns a copy; the input, which a group
 * preflight may share between launches, is left alone. A step that already has
 * an ID keeps it.
 */
export function withPositionalStepIds<
  T extends {
    steps?: WorkflowStep[];
    parallelGroups?: ParallelGroupDefinition[];
  },
>(file: T): T {
  const steps = file.steps;
  if (!steps?.length) return file;
  const ids = positionalStepIds(steps.length, file.parallelGroups);
  // Copy the property descriptors, not the enumerable values: the parser
  // attaches `warnings` and `outerTemplate` as non-enumerable properties,
  // which a spread would silently drop.
  const copy = Object.defineProperties(
    {},
    Object.getOwnPropertyDescriptors(file)
  ) as T;
  copy.steps = steps.map((step, index) =>
    step._runtime?.stepId
      ? step
      : ({
          ...step,
          _runtime: { ...step._runtime, stepId: ids[index] },
        } as WorkflowStep)
  );
  return copy;
}

/**
 * The step key of the parent step a child run was launched from (I10): the
 * queue step's `stepId`, or the constant `finalStep`. Passes of the final step
 * share the key and are told apart by the link's `loopIndex`.
 */
export function stepKeyOfParentLink(
  link:
    | { phase: typeof FINAL_STEP_PHASES.QUEUE; stepId: string }
    | { phase: typeof FINAL_STEP_PHASES.FINAL_STEP }
): string {
  return link.phase === FINAL_STEP_PHASES.FINAL_STEP
    ? STEP_KEY_FORMAT.FINAL_STEP
    : link.stepId;
}

/** Resolve a step identity within a run to its current array position. */
export function findStepIndexById(
  steps: readonly WorkflowStep[],
  stepId: string
): number {
  return steps.findIndex((step) => step._runtime?.stepId === stepId);
}

/** Resolve a step by its durable identity, independent of its current position. */
export function findStepById(
  steps: readonly WorkflowStep[],
  stepId: string | undefined
): WorkflowStep | undefined {
  if (stepId === undefined || stepId.length === 0) {
    return undefined;
  }
  const index = findStepIndexById(steps, stepId);
  return index === -1 ? undefined : steps[index];
}

/** Clear execution metadata during rewind without changing step identity. */
export function resetStepRuntimeForRewind(step: WorkflowStep): WorkflowStep {
  const stepId = step._runtime?.stepId;
  const { _runtime: _omitted, ...definition } = step;
  return stepId === undefined
    ? definition
    : { ...definition, _runtime: { stepId } };
}

/**
 * Runtime fields that belong to a pending step's queue slot rather than to
 * any attempt: its identity (`stepId`, which the executor and the queue's disk
 * merge key on), and `rewoundFailure`, which keeps a rewound failed step's
 * recorded attempts attached to its position (`getProtectedTerminalFailure`).
 * Every other runtime field describes an attempt, and a pending step has none.
 */
const QUEUE_SLOT_RUNTIME_FIELDS = ["stepId", "rewoundFailure"] as const;

/**
 * Carry `existing`'s queue-slot runtime onto `replacement`, a step that took
 * its slot through an edit that changed its kind (an MCP lane wrap or unwrap,
 * D14). Such an edit replaces the step wholesale and drops its runtime, but it
 * is still the same queue slot. Fields `replacement` already sets win.
 */
export function carryQueueSlotRuntime(
  existing: WorkflowStep,
  replacement: WorkflowStep
): WorkflowStep {
  const carried: Record<string, unknown> = {};
  for (const field of QUEUE_SLOT_RUNTIME_FIELDS) {
    const value = existing._runtime?.[field];
    if (value !== undefined && replacement._runtime?.[field] === undefined) {
      carried[field] = value;
    }
  }
  if (Object.keys(carried).length === 0) return replacement;
  return {
    ...replacement,
    _runtime: { ...replacement._runtime, ...carried },
  } as WorkflowStep;
}

/** Join an inline path into the single key used in URLs, test-lineage indexes and logs. */
export function inlinePathKey(path: InlinePath): string {
  return path.join(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR);
}

/** Inverse of {@link inlinePathKey}; an empty key is the empty path. */
export function parseInlinePathKey(key: string): InlinePath {
  return key.length === 0
    ? []
    : key.split(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR);
}
