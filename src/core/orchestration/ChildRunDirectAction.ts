import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  RUN_CONTINUATION_ACTIONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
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

/**
 * A child address whose caller is that child's own execution. Only
 * {@link ownExecutionOf} makes one. The vouching lives in a module-private
 * `WeakSet` of the exact objects it returned, so it is not a field: an
 * address parsed from JSON, one a user, the dashboard or the CLI names, and
 * one derived by spreading an own-execution address (a grandchild's) all
 * lack it and are refused.
 */
export interface OwnChildRunAddress extends ChildRunAddress {
  readonly [ownExecutionBrand]: true;
}

declare const ownExecutionBrand: unique symbol;

const ownExecutionAddresses = new WeakSet<ChildRunAddress>();

/**
 * What a child's own execution may do to its own queue: dynamic extension
 * (append) and editing, which covers remove and reorder. These are the
 * validation actions `RunContinuationService` passes for those operations.
 * It may never `continue` itself (its parent's step owns that, D6) and is
 * never re-run or edited from outside.
 */
const OWN_EXECUTION_ACTIONS: ReadonlySet<string> = new Set([
  RUN_CONTINUATION_ACTIONS.APPEND,
  RUN_CONTINUATION_ACTIONS.EDIT,
]);

/** Mark a child address as acted on by that child's own execution. */
export function ownExecutionOf(address: ChildRunAddress): OwnChildRunAddress {
  const own = { ...address } as OwnChildRunAddress;
  ownExecutionAddresses.add(own);
  return own;
}

function isOwnExecution(
  address: ChildRunAddress
): address is OwnChildRunAddress {
  return ownExecutionAddresses.has(address);
}

/**
 * Refuse a child address unless its own execution is appending or editing.
 * A call that names no action is an inner writer (the transaction behind an
 * already validated action), so it needs only the origin.
 */
export function assertChildRunActionAllowed(
  address: RunAddress,
  action?: string
): void {
  if (!isChildRunAddress(address)) return;
  if (
    !isOwnExecution(address) ||
    (action !== undefined && !OWN_EXECUTION_ACTIONS.has(action))
  ) {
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
