import type { RunRef, WorkflowKey } from "../types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "../types/DashboardConstants";
import type { ChildRunPath, RunAddress } from "../types/SubWorkflowTypes";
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

/** What `LIST_STEP_CHILD_RUNS` is asked against: a validated run (with its child path) or a draft lineage. */
export interface StepChildRunsParent {
  workflowKey: WorkflowKey;
  runRef?: RunRef;
  child?: ChildRunPath;
}

/**
 * The parent a `LIST_STEP_CHILD_RUNS` message names: a run address (root or
 * child, validated like every client-supplied child path) or a draft lineage
 * address (`kind: "draft"`, no run). Anything else is undefined.
 */
export function parseStepChildRunsParent(
  value: unknown
): StepChildRunsParent | undefined {
  const candidate = value as
    { workflowKey?: unknown; kind?: unknown } | null | undefined;
  if (!candidate || typeof candidate.workflowKey !== "string") return undefined;
  if (candidate.kind !== undefined) {
    if (candidate.kind !== WORKFLOW_VIEW_ADDRESS_KIND.DRAFT) return undefined;
    try {
      assertValidWorkflowKey(candidate.workflowKey);
    } catch {
      return undefined;
    }
    return { workflowKey: candidate.workflowKey };
  }
  const run = changesMessageRunAddress({ run: value });
  return run
    ? {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        ...(run.child ? { child: run.child } : {}),
      }
    : undefined;
}
