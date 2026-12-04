import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import { transformFinalStep } from "../../core/orchestration/RunContinuationService";
import type { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { RUN_CONTINUATION_ACTIONS } from "../../types/DashboardConstants";
import type { PromptQueue } from "../../core/PromptQueue";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";

/** Exercise the production replacement API when a case changes selected fields. */
export async function updateQueueStep(
  queue: PromptQueue,
  index: number,
  updates: Partial<WorkflowStep>
): Promise<void> {
  await queue.replaceStep(index, {
    ...queue.getState().steps[index],
    ...updates,
  } as WorkflowStep);
}

/** Exercise final-step changes through the live child-definition transaction. */
export function updateChildFinalStep(
  workspace: string,
  address: ChildRunAddress,
  finalStep: WorkflowStep | null,
  clearProperties: string[] | undefined,
  revision: number,
  lineageRepository?: WorkflowLineageRepository,
  _allowInterrupted?: boolean
) {
  return ChildDefinitionTransaction.mutate(
    workspace,
    address,
    revision,
    (source) => transformFinalStep(source, finalStep, clearProperties),
    { action: RUN_CONTINUATION_ACTIONS.EDIT, lineageRepository }
  );
}
