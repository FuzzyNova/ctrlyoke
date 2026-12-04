import { childRunLevelsKey } from "@root/utils/ChildRunSelector";
import { inlinePathKey } from "@root/utils/InlinePath";
/**
 * Stable client view-address comparison.
 *
 * A `WorkflowViewAddress` is the client's editing/viewing target, and several
 * unrelated layers need to ask "is this message about the address I am looking
 * at?" — the recent-workflows list, route application, and the message handler
 * that decides whether an in-flight run-view switch owns the address. Keeping
 * one implementation here prevents those copies from drifting apart.
 */
import type {
  WorkflowSummary,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineFrameMode,
} from "@root/types/DashboardConstants";
import { sameViewAddress } from "@root/utils/WorkflowViewAddress";

export function areWorkflowAddressesEqual(
  left: WorkflowViewAddress | null | undefined,
  right: WorkflowViewAddress | null | undefined
): boolean {
  return sameViewAddress(left, right);
}

/**
 * What Save writes for the view on screen: the view itself, or, inside an
 * inline workflow, the workflow it belongs to (every inline edit is already
 * committed there; an inline workflow has no file of its own).
 */
export function saveTargetAddress(
  displayed: WorkflowViewAddress | null
): WorkflowViewAddress | null {
  return displayed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    ? displayed.base
    : displayed;
}

export type RunViewAddress = Extract<WorkflowViewAddress, { kind: "run" }>;

/**
 * The run address of a live workflow summary, or null while the summary has
 * no run identity yet. Runtime actions target this, never an instance UUID.
 */
export function workflowRunAddress(
  workflow: Pick<WorkflowSummary, "workflowKey" | "runRef">
): RunViewAddress | null {
  return workflow.workflowKey && workflow.runRef
    ? {
        workflowKey: workflow.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: workflow.runRef,
      }
    : null;
}

/** Return the stable record key for a client's addressed workflow view. */
export function workflowViewAddressKey(address: WorkflowViewAddress): string {
  switch (address.kind) {
    case WORKFLOW_VIEW_ADDRESS_KIND.RUN:
      return `${address.workflowKey}:run:${address.runRef}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.INLINE:
      return `${workflowViewAddressKey(address.base)}:inline:${inlinePathKey(address.inlinePath)}${childRunLevelsKey(address.levels) ? `:levels:${childRunLevelsKey(address.levels)}` : ""}`;
    case WORKFLOW_VIEW_ADDRESS_KIND.DRAFT:
      return `${address.workflowKey}:draft`;
  }
}

/** An inline stack's innermost frame; undefined with no frames. */
export function topInlineFrame<Frame>(state: {
  inlineFrames: ReadonlyArray<Frame>;
}): Frame | undefined {
  return state.inlineFrames[state.inlineFrames.length - 1];
}

/** The mode of an inline stack's innermost frame; undefined with no frames (a frame without a mode is a definition). */
export function topInlineFrameMode(state: {
  inlineFrames: ReadonlyArray<{ mode?: InlineFrameMode }>;
}): InlineFrameMode | undefined {
  const top = topInlineFrame(state);
  return top ? (top.mode ?? INLINE_FRAME_MODES.DEFINITION) : undefined;
}

/**
 * The single answer to "does the innermost frame show a joined child run the
 * host lets this client edit": a run-mode frame the host sent no read-only
 * state for (a file child, and anything below one, carries it). Pure so the
 * hooks and the inbound message router share one predicate.
 */
export function isEditableRunModeState(state: {
  inlineFrames: ReadonlyArray<{ mode?: InlineFrameMode }>;
  inlineProjectionReadOnly: unknown;
}): boolean {
  return (
    topInlineFrameMode(state) === INLINE_FRAME_MODES.RUN &&
    state.inlineProjectionReadOnly === null
  );
}

/**
 * Whether the view on screen is a run's (a stored or live run's output and
 * steps) rather than an editable definition: a RUN address, or an INLINE
 * address whose innermost frame is in run mode. The single answer for display
 * decisions (history paging, run summary, minimap); edit gates stay on
 * `useIsViewingInlineProjection`, which is true in both modes.
 */
export function isRunShown(
  address: WorkflowViewAddress | null | undefined,
  frameMode: InlineFrameMode | undefined
): boolean {
  if (!address) return false;
  if (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) return true;
  return (
    address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE &&
    frameMode === INLINE_FRAME_MODES.RUN
  );
}

/**
 * Whether `address` is the INLINE address of the innermost frame, which must be
 * in run mode. A child-run snapshot is only meaningful for that frame: one that
 * arrives after Back, or for a level the stack no longer shows, is stale.
 */
export function isTopRunModeFrameAddress(
  state: {
    inlineFrames: ReadonlyArray<{
      mode?: InlineFrameMode;
      address?: WorkflowViewAddress | null;
    }>;
  },
  address: WorkflowViewAddress
): boolean {
  const top = topInlineFrame(state);
  return (
    top?.mode === INLINE_FRAME_MODES.RUN &&
    !!top.address &&
    workflowViewAddressKey(top.address) === workflowViewAddressKey(address)
  );
}
