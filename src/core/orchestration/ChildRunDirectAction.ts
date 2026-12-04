import type { JoinedChildRun } from "./ChildRunStore";
import {
  RUN_CONTINUATION_ACTIONS,
  type RunContinuationAction,
} from "../../types/DashboardConstants";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { isChildRunAddress } from "../../types/SubWorkflowTypes";

/**
 * A direct action (continue, append, edit, remove, reorder, Re-run) a child run
 * does not admit: any action on a legacy self-contained child (design §8), and
 * any but a host's direct continue on a child address. Joined definition
 * mutations are checked by RunContinuationService and committed through
 * ChildDefinitionTransaction.
 */
export class ChildRunDirectActionError extends Error {
  constructor(action?: RunContinuationAction, reason?: string) {
    super(
      reason ??
        `Cannot ${action ?? "act on"} a sub-workflow child run directly; continue the parent run instead`
    );
    this.name = "ChildRunDirectActionError";
  }
}

/**
 * Q6 (design §7.2): a joined child is not continued directly while its root
 * run executes. Running both would bypass the parallel-group checkout
 * protections, and the root re-enters the child itself.
 */
export const PARENT_RUN_RUNNING_MESSAGE =
  "The parent run is running; queue the step and it runs when the parent re-enters this step, or continue it after the parent stops";

/**
 * Q7 (design §7.2): the root is not continued, resumed or re-run while one of
 * its sub-workflows runs on its own (a direct continue), because the root
 * would have to take over the tree lock that continue holds.
 */
export const SUB_WORKFLOW_RUNNING_MESSAGE =
  "A sub-workflow of this run is running; wait for it to finish or stop it first";

/** A direct continue of a child that is not a trusted joined inline child. */
export function childRunNotContinuableMessage(reason: string): string {
  return `Cannot continue this sub-workflow run directly: ${reason}`;
}

/** The refusal of any action on a legacy self-contained child (design §8). */
export function legacyChildRunError(
  action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.CONTINUE
): ChildRunDirectActionError {
  return new ChildRunDirectActionError(
    action,
    `Cannot ${action} this sub-workflow run directly: it was recorded before sub-workflow runs joined their parent run and is read-only`
  );
}

/** Refuse any action on a legacy self-contained child (design §8). */
export function assertChildRunNotLegacy(
  joined: JoinedChildRun,
  action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.CONTINUE
): void {
  if (joined.legacy) throw legacyChildRunError(action);
}

/**
 * Shared execution and mutation eligibility for CLI append/continue, the
 * definition transactions and the engine. A legacy self-contained child
 * (design §8) is display-only: every action on it is refused with one typed
 * error. An untrusted joined child cannot be continued.
 */
export function assertChildRunContinuable(
  joined: JoinedChildRun,
  action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.CONTINUE
): void {
  assertChildRunNotLegacy(joined, action);
  if (!joined.trusted) {
    throw new Error(
      childRunNotContinuableMessage(joined.reason ?? "it is not trusted")
    );
  }
}

/**
 * A child address a host has decided to continue directly (design §7.2).
 * Only {@link directContinuationOf} makes one, vouched for in a
 * module-private `WeakSet`, so an address parsed from JSON or derived by
 * spreading is not one. It admits continue and the append transaction
 * preceding it; the engine still refuses a legacy or untrusted child when it
 * loads the run.
 */
export interface DirectChildContinuationAddress extends ChildRunAddress {
  readonly [directContinuationBrand]: true;
}

declare const directContinuationBrand: unique symbol;

const directContinuationAddresses = new WeakSet<ChildRunAddress>();

/** Mark a child address as the target of a direct continue. */
export function directContinuationOf(
  address: ChildRunAddress
): DirectChildContinuationAddress {
  const direct = { ...address } as DirectChildContinuationAddress;
  directContinuationAddresses.add(direct);
  return direct;
}

/** Whether `address` was made by {@link directContinuationOf}. */
export function isDirectContinuation(
  address: RunAddress
): address is DirectChildContinuationAddress {
  return isChildRunAddress(address) && directContinuationAddresses.has(address);
}

/**
 * Joined definition actions use the transaction (checked by the caller before
 * this); any other action on a child address needs a host's direct
 * continuation.
 */
export function assertChildRunActionAllowed(
  address: RunAddress,
  action?: RunContinuationAction
): void {
  if (!isChildRunAddress(address)) return;
  if (
    isDirectContinuation(address) &&
    (action === undefined ||
      action === RUN_CONTINUATION_ACTIONS.CONTINUE ||
      action === RUN_CONTINUATION_ACTIONS.APPEND)
  ) {
    return;
  }
  throw new ChildRunDirectActionError(action);
}
