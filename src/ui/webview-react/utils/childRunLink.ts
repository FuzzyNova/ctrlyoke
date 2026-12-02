import type {
  RunRef,
  SubWorkflowRuntimeMetadata,
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { ChildRunPath, RunAddress } from "@root/types/SubWorkflowTypes";
import {
  childRunAddressOf,
  latestChildPass,
} from "@root/utils/ChildRunIdentity";

/**
 * Where a workflow step's child run is opened. `workflowKey`/`runRef` name the
 * run to load: the child's own legacy lineage run, or, with `child`, the root
 * run the relocated child lives under.
 */
export interface WorkflowRunLink {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  child?: ChildRunPath;
  workflowName?: string;
}

/** The run a view is showing, as the parent of any child its steps launched. */
function parentRunAddress(
  viewed: WorkflowViewAddress | null | undefined
): RunAddress | undefined {
  const base =
    viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ? undefined : viewed;
  if (base?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return undefined;
  return base.child?.length
    ? {
        workflowKey: base.workflowKey,
        runRef: base.runRef,
        child: [base.child[0], ...base.child.slice(1)],
      }
    : { workflowKey: base.workflowKey, runRef: base.runRef };
}

/**
 * The child run a step launched, resolved by the host's own
 * `childRunAddressOf` against the run on screen: a recorded `childRun` (or a
 * finalStep's latest `childRunsByPass`) is a child address under it, a legacy
 * key/ref pair is that lineage's run.
 */
export function childRunLinkOf(
  runtime: SubWorkflowRuntimeMetadata | undefined,
  viewed: WorkflowViewAddress | null | undefined
): WorkflowRunLink | undefined {
  const parent = parentRunAddress(viewed);
  if (!runtime || !parent) {
    // No run on screen (a draft): only a legacy link can be followed.
    return runtime?.childWorkflowKey && runtime.childRunRef
      ? { workflowKey: runtime.childWorkflowKey, runRef: runtime.childRunRef }
      : undefined;
  }
  const address = childRunAddressOf(
    runtime,
    parent,
    runtime.childRun ? undefined : latestChildPass(runtime)
  );
  return address
    ? {
        workflowKey: address.workflowKey,
        runRef: address.runRef,
        ...(address.child ? { child: address.child } : {}),
      }
    : undefined;
}

/** The view address a link navigates to. */
export function childRunLinkAddress(
  link: Pick<WorkflowRunLink, "workflowKey" | "runRef" | "child">
): WorkflowViewAddress {
  return {
    workflowKey: link.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: link.runRef,
    ...(link.child?.length ? { child: link.child } : {}),
  };
}
