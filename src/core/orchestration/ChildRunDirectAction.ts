import type { JoinedChildRun } from "./ChildRunStore";
import {
  RUN_CONTINUATION_ACTIONS,
  type RunContinuationAction,
} from "../../types/DashboardConstants";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { isChildRunAddress } from "../../types/SubWorkflowTypes";

/**
 * A direct action (continue, append, edit, remove, reorder, Re-run) aimed at a
 * self-contained child run. Joined definition mutations are checked by
 * RunContinuationService and committed through ChildDefinitionTransaction;
 * other child actions still require the execution origins below.
 */
export class ChildRunDirectActionError extends Error {
  constructor(action?: RunContinuationAction) {
    super(
      `Cannot ${action ?? "act on"} a sub-workflow child run directly; continue the parent run instead`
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

/** Shared execution eligibility for CLI append/continue and the engine. */
export function assertChildRunContinuable(
  joined: JoinedChildRun,
  action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.CONTINUE
): void {
  if (joined.selfContained && !joined.legacy)
    throw new ChildRunDirectActionError(action);
  if (joined.legacy || !joined.trusted) {
    throw new Error(
      childRunNotContinuableMessage(
        joined.legacy
          ? "it was recorded before sub-workflow runs joined their parent run and is read-only"
          : (joined.reason ?? "it is not trusted")
      )
    );
  }
}

/**
 * A child address a host has decided to continue directly (design §7.2).
 * Only {@link directContinuationOf} makes one, vouched for in a
 * module-private `WeakSet` like {@link OwnChildRunAddress}. It admits continue
 * and the append transaction preceding it; the engine still refuses a self-contained,
 * legacy or untrusted child when it loads the run.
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
 * Joined definition actions use the transaction. Self-contained children
 * still require their own execution; direct continuation requires a host.
 */
export function assertChildRunActionAllowed(
  address: RunAddress,
  action?: RunContinuationAction,
  joined = false
): void {
  if (!isChildRunAddress(address)) return;
  if (
    joined &&
    (action === undefined ||
      action === RUN_CONTINUATION_ACTIONS.APPEND ||
      action === RUN_CONTINUATION_ACTIONS.EDIT)
  )
    return;
  if (
    isDirectContinuation(address) &&
    (action === undefined ||
      action === RUN_CONTINUATION_ACTIONS.CONTINUE ||
      action === RUN_CONTINUATION_ACTIONS.APPEND)
  ) {
    return;
  }
  if (
    !isOwnExecution(address) ||
    (action !== undefined && !OWN_EXECUTION_ACTIONS.has(action))
  ) {
    throw new ChildRunDirectActionError(action);
  }
}
