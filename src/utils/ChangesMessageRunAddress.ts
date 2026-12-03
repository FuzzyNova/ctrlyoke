import type { RunAddress } from "../types/SubWorkflowTypes";
import { childAddressOf } from "./ChildRunIdentity";
import { parseClientChildPath } from "./WorkflowViewAddress";
import { assertValidRunRef, assertValidWorkflowKey } from "./WorkflowPaths";

/**
 * The run a changes-dialog message names: `LOAD_CHILD_RUN_CHANGES` carries it
 * as `run`, an undo/redo message as `data` (`workflowKey`, `runRef` and an
 * optional `child`). Messages come from a client, so every part is validated;
 * an unreadable or malformed address is undefined and never read as the root.
 * The child path goes through `parseClientChildPath`, the one validator of
 * client-supplied child paths.
 */
export function changesMessageRunAddress(
  message: unknown
): RunAddress | undefined {
  const carrier = message as
    { run?: unknown; data?: unknown } | null | undefined;
  const source = (carrier?.run ?? carrier?.data) as
    | { workflowKey?: unknown; runRef?: unknown; child?: unknown }
    | null
    | undefined;
  if (
    !source ||
    typeof source.workflowKey !== "string" ||
    typeof source.runRef !== "string"
  ) {
    return undefined;
  }
  try {
    assertValidWorkflowKey(source.workflowKey);
    assertValidRunRef(source.runRef);
  } catch {
    return undefined;
  }
  const root = { workflowKey: source.workflowKey, runRef: source.runRef };
  if (source.child === undefined) return root;
  const child = parseClientChildPath(source.child);
  return child ? childAddressOf(root, child) : undefined;
}
