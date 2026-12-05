import type {
  InlinePath,
  InlineViewAddress,
  RunRef,
  WorkflowKey,
  WorkflowLineageViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { ChildRunLevelSelection } from "@root/utils/ChildRunSelector";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

/** The brand step for a test's literal key, so addresses need no `as never`. */
export const testWorkflowKey = (key: string): WorkflowKey => key as WorkflowKey;

export const testRunRef = (ref: string): RunRef => ref as RunRef;

/** A RUN view address for a test. */
export function runViewAddress(
  workflowKey: string,
  runRef: string
): Extract<WorkflowLineageViewAddress, { runRef: RunRef }> {
  return {
    workflowKey: testWorkflowKey(workflowKey),
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: testRunRef(runRef),
  };
}

/** An INLINE view address for a test, hanging from `base`. */
export function inlineViewAddress(
  base: WorkflowLineageViewAddress,
  inlinePath: InlinePath,
  levels?: readonly ChildRunLevelSelection[]
): InlineViewAddress {
  return {
    workflowKey: base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath,
    ...(levels ? { levels } : {}),
  };
}
