import type { WorkflowStep } from "@store/workflowStore";

/**
 * Where a step inserted after `afterIndex` landed. The host may place it later
 * than `afterIndex + 1` (an insert inside a live parallel group goes after the
 * group), so prefer the one step whose id is new. Returns -1 until the queue
 * has grown by exactly one step.
 */
export function findInsertedStepIndex(
  before: readonly WorkflowStep[],
  after: readonly WorkflowStep[],
  afterIndex: number
): number {
  if (after.length !== before.length + 1) return -1;
  const known = new Set(before.map((step) => step._runtime?.stepId));
  const byId = after.findIndex(
    (step) => step._runtime?.stepId && !known.has(step._runtime.stepId)
  );
  return byId >= 0 ? byId : afterIndex + 1;
}
