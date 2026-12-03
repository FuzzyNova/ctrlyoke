/**
 * Navigation into an INLINE address or a child run, through the host's one
 * `OPEN_INLINE_ADDRESS` entry (design §2.5): it closes this client's stack and
 * restores the chain the address names. The webview never converts a child
 * directory path into an inline address itself (only the host can resolve a
 * level-1 segment against the root run's definition), so anything that holds
 * only a child path sends it as `child`.
 */
import type {
  RunRef,
  SubWorkflowRuntimeMetadata,
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";
import type {
  ChildRunAddress,
  ChildRunPath,
  ChildRunPathEntry,
  RunAddress,
} from "@root/types/SubWorkflowTypes";
import {
  childSegmentOfInlineSegment,
  type ChildRunLevelSelection,
} from "@root/utils/ChildRunSelector";
import {
  childRunAddressOf,
  latestChildPass,
} from "@root/utils/ChildRunIdentity";

type InlineViewAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

interface VsCodeLike {
  postMessage: (message: unknown) => void;
}

/** Open an INLINE address (levels included), replacing this client's stack. */
export function openInlineAddress(
  vscode: VsCodeLike,
  address: InlineViewAddress
): void {
  vscode.postMessage({ type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS, address });
}

/** Navigate to the child run a directory address names; the host finds its inline address. */
export function openChildRunAddress(
  vscode: VsCodeLike,
  link: { workflowKey: WorkflowKey; runRef: RunRef; child?: ChildRunPath }
): boolean {
  const [first, ...rest] = link.child ?? [];
  if (!first) return false;
  // Only the address travels: a link may carry display fields of its own.
  const child: ChildRunAddress = {
    workflowKey: link.workflowKey,
    runRef: link.runRef,
    child: [first, ...rest],
  };
  vscode.postMessage({ type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS, child });
  return true;
}

/** What a frame's picker can change: the attempt of its step, or a finalStep's pass. */
export function frameSelectionAddress(
  frame: Pick<InlineProjectionViewFrame, "address" | "depth" | "selection">,
  change: ChildRunLevelSelection
): InlineViewAddress | undefined {
  const address = frame.address;
  if (!address || address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    return undefined;
  }
  // The frame's own address ends at its level, so deeper levels are already
  // cut off: another attempt has different nested runs.
  const levels: ChildRunLevelSelection[] = [];
  for (let index = 0; index < frame.depth - 1; index++) {
    levels.push(address.levels?.[index] ?? {});
  }
  levels.push(change);
  return { ...address, levels };
}

/** The mode a frame without a `mode` has (an older host only knew definitions). */
export function frameModeOf(
  frame: Pick<InlineProjectionViewFrame, "mode">
): NonNullable<InlineProjectionViewFrame["mode"]> {
  return frame.mode ?? INLINE_FRAME_MODES.DEFINITION;
}

/**
 * The child run a workflow step launched, as plain data for the step card:
 * its directory address, plus the step's display name.
 */
export interface StepChildRun extends ChildRunAddress {
  workflowName?: string;
}

/**
 * The directory address of the run a run-mode inline stack shows, rebuilt from
 * the frames' effective selections (the host resolved each level's pass and
 * attempt). Undefined unless every level is in run mode on a run base.
 */
function shownRunAddress(
  viewed: InlineViewAddress,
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

/**
 * The run the client's view shows: a RUN address names its own run, and a
 * run-mode INLINE stack the child at its top. Undefined for a draft, a
 * definition-mode frame or an unresolved stack.
 */
export function shownRunAddressOfView(
  viewed: WorkflowViewAddress | null | undefined,
  frames: readonly InlineProjectionViewFrame[]
): RunAddress | undefined {
  if (!viewed) return undefined;
  if (viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
    return { workflowKey: viewed.workflowKey, runRef: viewed.runRef };
  }
  return viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    ? shownRunAddress(viewed, frames)
    : undefined;
}

/**
 * The child run a step launched, resolved by `childRunAddressOf` against the
 * run on screen: a recorded `childRun` (or a finalStep's latest
 * `childRunsByPass`) is a child address under it. Undefined for a draft or a
 * definition-mode frame, where there is no run to follow.
 */
export function stepChildRunAddress(
  runtime: SubWorkflowRuntimeMetadata | undefined,
  viewed: WorkflowViewAddress | null | undefined,
  frames: readonly InlineProjectionViewFrame[] = []
): ChildRunAddress | undefined {
  if (!runtime || !viewed) return undefined;
  let parent: RunAddress | undefined;
  if (viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    parent = shownRunAddress(viewed, frames);
  } else if (viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
    parent = { workflowKey: viewed.workflowKey, runRef: viewed.runRef };
  }
  if (!parent) return undefined;
  const address = childRunAddressOf(
    runtime,
    parent,
    runtime.childRun ? undefined : latestChildPass(runtime)
  );
  return address?.child ? (address as ChildRunAddress) : undefined;
}
