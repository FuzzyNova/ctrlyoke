import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "../../types/DashboardConstants";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { isChildRunAddress } from "../../types/SubWorkflowTypes";

/**
 * A direct action (continue, append, edit, remove, reorder, Re-run) aimed at a
 * child run. Until a child's definition moves into its parent run, the only
 * writer of a child run is its own execution; everything else continues the
 * parent run instead.
 */
export class ChildRunDirectActionError extends Error {
  constructor(action = "act on") {
    super(
      `Cannot ${action} a sub-workflow child run directly; continue the parent run instead`
    );
    this.name = "ChildRunDirectActionError";
  }
}

const attachedChildRuns = new WeakSet<ChildRunAddress>();

/**
 * Mark a child address as the caller's own execution (the run an MCP server
 * is attached to), the one direct action still allowed: dynamic queue
 * extension. Only an address object passed through here is accepted by
 * `assertChildRunActionAllowed`; a rebuilt or copied address is not.
 */
export function vouchForAttachedChildRun(
  address: ChildRunAddress
): ChildRunAddress {
  attachedChildRuns.add(address);
  return address;
}

/** Refuse a child address that was not vouched for as the caller's own run. */
export function assertChildRunActionAllowed(
  address: RunAddress,
  action?: string
): void {
  if (isChildRunAddress(address) && !attachedChildRuns.has(address)) {
    throw new ChildRunDirectActionError(action);
  }
}

/** A RUN view address that names a top-level run, never a child run. */
export interface TopLevelRunViewAddress {
  workflowKey: WorkflowKey;
  kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.RUN;
  runRef: RunRef;
  readonly child?: undefined;
}

/**
 * Narrow a RUN view address to a top-level run. The interim child-run view
 * (`child` set) is read-only, so every mutation path goes through this and
 * refuses it instead of acting on the root run it hangs from.
 */
export function requireTopLevelRunView(
  address: Extract<WorkflowViewAddress, { kind: "run" }>,
  action?: string
): TopLevelRunViewAddress {
  if (address.child !== undefined) throw new ChildRunDirectActionError(action);
  return {
    workflowKey: address.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: address.runRef,
  };
}
