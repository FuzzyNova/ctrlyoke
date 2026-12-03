import type {
  RunRef,
  SubWorkflowRuntimeMetadata,
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";
import type {
  ChildRunPath,
  ChildRunPathEntry,
  RunAddress,
} from "@root/types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "@root/utils/ChildRunSelector";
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

/**
 * The directory address of the run a run-mode inline stack shows, rebuilt from
 * the frames' effective selections (the host resolved each level's pass and
 * attempt). Undefined unless every level is in run mode on a run base.
 */
function shownChildRunAddress(
  viewed: Extract<WorkflowViewAddress, { kind: "inline" }>,
  frames: readonly InlineProjectionViewFrame[]
): RunAddress | undefined {
  if (viewed.base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return undefined;
  const top = frames[frames.length - 1];
  if (top?.mode !== INLINE_FRAME_MODES.RUN) return undefined;
  const path: ChildRunPathEntry[] = [];
  for (const [index, segment] of viewed.inlinePath.entries()) {
    const selection = frames[index]?.selection;
    if (selection?.attempt === undefined) return undefined;
    path.push({
      segment: childSegmentOfInlineSegment(segment, selection.pass),
      attempt: selection.attempt,
    });
  }
  const [first, ...rest] = path;
  return first
    ? {
        workflowKey: viewed.base.workflowKey,
        runRef: viewed.base.runRef,
        child: [first, ...rest],
      }
    : undefined;
}

/** The run a view is showing, as the parent of any child its steps launched. */
function parentRunAddress(
  viewed: WorkflowViewAddress | null | undefined,
  frames: readonly InlineProjectionViewFrame[]
): RunAddress | undefined {
  if (viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    return shownChildRunAddress(viewed, frames);
  }
  if (viewed?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return undefined;
  return viewed.child?.length
    ? {
        workflowKey: viewed.workflowKey,
        runRef: viewed.runRef,
        child: [viewed.child[0], ...viewed.child.slice(1)],
      }
    : { workflowKey: viewed.workflowKey, runRef: viewed.runRef };
}

/**
 * The child run a step launched, resolved by the host's own
 * `childRunAddressOf` against the run on screen: a recorded `childRun` (or a
 * finalStep's latest `childRunsByPass`) is a child address under it.
 */
export function childRunLinkOf(
  runtime: SubWorkflowRuntimeMetadata | undefined,
  viewed: WorkflowViewAddress | null | undefined,
  frames: readonly InlineProjectionViewFrame[] = []
): WorkflowRunLink | undefined {
  const parent = parentRunAddress(viewed, frames);
  // No run on screen (a draft): there is no child to follow.
  if (!runtime || !parent) return undefined;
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
