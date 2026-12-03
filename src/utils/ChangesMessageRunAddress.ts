import type { RunAddress } from "../types/SubWorkflowTypes";
import { parseChildRunSegment, positiveInteger } from "./ChildRunSelector";
import {
  assertValidRunRef,
  assertValidWorkflowKey,
  childAddressOf,
} from "./WorkflowPaths";

/**
 * The run a changes-dialog message names: `LOAD_CHILD_RUN_CHANGES` carries it
 * as `run`, an undo/redo message as `data` (`workflowKey`, `runRef` and an
 * optional `child`). Messages come from a client, so every part is validated;
 * an unreadable or malformed address is undefined and never read as the root.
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
  if (!Array.isArray(source.child) || source.child.length === 0) {
    return undefined;
  }
  const entries: Array<{ segment: string; attempt: number }> = [];
  for (const entry of source.child as unknown[]) {
    const candidate = entry as { segment?: unknown; attempt?: unknown } | null;
    if (
      !candidate ||
      typeof candidate.segment !== "string" ||
      !parseChildRunSegment(candidate.segment) ||
      typeof candidate.attempt !== "number" ||
      !positiveInteger(candidate.attempt)
    ) {
      return undefined;
    }
    entries.push({ segment: candidate.segment, attempt: candidate.attempt });
  }
  return childAddressOf(root, entries);
}
