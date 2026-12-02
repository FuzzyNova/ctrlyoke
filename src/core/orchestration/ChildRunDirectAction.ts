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
