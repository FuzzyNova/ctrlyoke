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
} from "@root/types/SubWorkflowTypes";
import type { ChildRunLevelSelection } from "@root/utils/ChildRunSelector";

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

/** Open the child run a directory address names; the host finds its inline address. */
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
