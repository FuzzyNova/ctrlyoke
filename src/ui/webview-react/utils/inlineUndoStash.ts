/**
 * The undo stash of an open inline-projection stack (design §3, "Ancestor
 * frames").
 *
 * zundo keeps one history, and the projection on screen is its own epoch. When
 * a deeper frame opens, the level above it parks its history here; Back puts it
 * back. Every commit made below changes each ancestor's definition in the
 * parent, so the host sends the new ancestor levels (`ancestors` on the view
 * that follows a commit) and each parked history gets one more entry: the old
 * present goes to the past, the future is cleared. Undoing in an ancestor is
 * then an ordinary wrapper replacement, committed through the parent's own
 * `UNDO_REDO_SYNC`.
 *
 * Index = level: `stash[0]` is the base's epoch, `stash[n]` the frame at depth
 * n's. While frames are open the innermost epoch lives in the stores, so the
 * stash holds one entry per frame (`stash.length === frames.length`).
 *
 * A present is never restored from here: the host reloads it (the base's run
 * view, a frame's projection). Only the history is. The stashed present exists
 * so the next commit can push the right entry onto the past.
 */
import type { InlineProjectionAncestorDefinition } from "@root/types/WebviewMessageTypes";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { STEP_STATUS } from "@root/types/DashboardConstants";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import {
  undoableStatesEqual,
  useWorkflowStore,
  type UndoableWorkflowState,
  type WorkflowStep,
} from "@store/workflowStore";

/** Root label of the header breadcrumb: the workflow the frames hang from. */
export const INLINE_PARENT_LABEL = "Parent";

/** zundo's history limit (`workflowStore`), so an ancestor never outgrows it. */
const STASH_HISTORY_LIMIT = 100;

/**
 * The step editor's draft of the level above a frame, parked while the frame is
 * open. Opaque here: the step editor owns its shape and registers
 * {@link InlineEditorDraftHandlers}.
 */
export type InlineStashedEditorDraft = unknown;

/**
 * The new-step draft (the prompt editor's current text for a step not yet
 * added), taken from the level being left. Unlike the rest of the editor it is
 * not per level: navigation into, out of or away from a projection carries it
 * as it is and never clears it, as across workflow switches. Opaque here.
 */
export type InlineCarriedNewStepDraft = unknown;

export interface InlineEditorDraftHandlers {
  /** The open step-editor draft of the level on screen, or null when it has none. */
  capture: () => InlineStashedEditorDraft | null;
  /** The new-step draft of the level on screen, to carry to the next one. */
  captureNewStep: () => InlineCarriedNewStepDraft;
  /**
   * A level entered for the first time: a fresh editor holding `carried`.
   * `left` is the parked draft of the level just left (null when none).
   */
  openLevel: (
    left: InlineStashedEditorDraft | null,
    carried: InlineCarriedNewStepDraft
  ) => void;
  /** Put a parked draft back after Back (null: the level had none), keeping `carried`. */
  restore: (
    draft: InlineStashedEditorDraft | null,
    carried: InlineCarriedNewStepDraft
  ) => void;
}

export interface InlineUndoStashEntry {
  past: UndoableWorkflowState[];
  future: UndoableWorkflowState[];
  /** The level's definition as of the last commit this client saw. */
  present: UndoableWorkflowState;
  editorDraft: InlineStashedEditorDraft | null;
  /** The level's own name, for the breadcrumb root and the tab title. */
  displayName: string | null;
}

let stash: InlineUndoStashEntry[] = [];
let returnToBase: {
  entry: InlineUndoStashEntry;
  address: WorkflowViewAddress | null;
} | null = null;
let editorDraftHandlers: InlineEditorDraftHandlers | null = null;

/** The step editor registers how to park and restore its draft (null to unregister). */
export function registerInlineEditorDraftHandlers(
  handlers: InlineEditorDraftHandlers | null
): void {
  editorDraftHandlers = handlers;
}

export function currentPresent(): UndoableWorkflowState {
  const state = useWorkflowStore.getState();
  return {
    steps: state.steps,
    parallelGroups: state.parallelGroups,
    workflowName: state.workflowName,
    finalStep: state.finalStep,
    undoWorkflowProperties: state.undoWorkflowProperties,
    undoContainingWorktreePresets: state.undoContainingWorktreePresets,
    runtimeUndoGeneration: state.runtimeUndoGeneration,
  };
}

/**
 * A host re-publish of the frame on screen replaced its definition. When that
 * changed the content (a step queued from the editor, a commit the client did
 * not make itself), it is one edit at this level and gets one undo entry:
 * `before` goes to the past and the future is cleared, as a local edit does.
 * The re-publish after an undo or redo, or a property edit the client already
 * recorded, carries the content the store already holds and adds nothing. The
 * level's name is a label derived from its content (the breadcrumb), so it
 * does not count as a change.
 */
export function recordInlineRepublishEdit(
  before: UndoableWorkflowState
): boolean {
  const after = currentPresent();
  if (
    undoableStatesEqual(before, { ...after, workflowName: before.workflowName })
  ) {
    return false;
  }
  const temporal = useWorkflowStore.temporal.getState();
  useWorkflowStore.temporal.setState({
    pastStates: [...temporal.pastStates, before].slice(-STASH_HISTORY_LIMIT),
    futureStates: [],
  });
  return true;
}

/** The epoch on screen: its zundo history, definition and step-editor draft. */
function captureCurrentEpoch(): InlineUndoStashEntry {
  const temporal = useWorkflowStore.temporal.getState();
  const state = useWorkflowStore.getState();
  return {
    past: [...temporal.pastStates] as UndoableWorkflowState[],
    future: [...temporal.futureStates] as UndoableWorkflowState[],
    present: currentPresent(),
    editorDraft: editorDraftHandlers?.capture() ?? null,
    displayName: state.workflowName ?? (state.fileName || null),
  };
}

/** A level the client never saw (a restored chain opens every frame at once). */
function emptyEntry(): InlineUndoStashEntry {
  return {
    past: [],
    future: [],
    present: {
      steps: [],
      parallelGroups: [],
      workflowName: null,
      finalStep: null,
      undoWorkflowProperties: {},
      runtimeUndoGeneration: 0,
    },
    editorDraft: null,
    displayName: null,
  };
}

function padTo(depth: number): void {
  while (stash.length < depth) stash.push(emptyEntry());
}

/**
 * The stack on screen is changing from `prevDepth` frames to `nextDepth`.
 * Call it before the new epoch is loaded into the stores (it parks the level
 * being left) and apply the returned entry after (it is the level being
 * returned to, whose history comes back; null when none does).
 */
export function advanceInlineStash(change: {
  prevDepth: number;
  nextDepth: number;
  /** A re-publish of the frame already on screen: nothing moves. */
  sameEpoch: boolean;
}): InlineUndoStashEntry | null {
  const { prevDepth, nextDepth, sameEpoch } = change;
  if (sameEpoch) {
    padTo(nextDepth);
    stash = stash.slice(0, nextDepth);
    return null;
  }
  if (prevDepth === 0) {
    stash = [captureCurrentEpoch()];
    padTo(nextDepth);
    return null;
  }
  if (nextDepth > prevDepth) {
    // The frame at depth `prevDepth` is level `prevDepth`: park it there.
    stash = stash.slice(0, prevDepth);
    padTo(prevDepth);
    stash.push(captureCurrentEpoch());
    padTo(nextDepth);
    return null;
  }
  if (nextDepth < prevDepth) {
    const returned = stash[nextDepth] ?? null;
    stash = stash.slice(0, nextDepth);
    return returned;
  }
  padTo(nextDepth);
  return null;
}

/**
 * The new-step draft on screen, taken before the editor is cleared for
 * another level (see {@link InlineCarriedNewStepDraft}).
 */
export function captureInlineCarriedNewStep(): InlineCarriedNewStepDraft {
  return editorDraftHandlers?.captureNewStep() ?? null;
}

/**
 * Give a level entered for the first time a fresh editor that still holds
 * the carried new-step draft. `leftDepth` is the stash index of the level
 * just parked by {@link advanceInlineStash}.
 */
export function openInlineLevelEditor(
  leftDepth: number,
  carried: InlineCarriedNewStepDraft
): void {
  editorDraftHandlers?.openLevel(
    stash[leftDepth]?.editorDraft ?? null,
    carried
  );
}

/**
 * Put a returned-to level's history (and step-editor draft) back into the
 * stores. `carried` defaults to the new-step draft on screen now; pass it
 * when the editor was already cleared.
 */
export function restoreInlineStashEntry(
  entry: InlineUndoStashEntry,
  carried: InlineCarriedNewStepDraft = captureInlineCarriedNewStep()
): void {
  useWorkflowStore.temporal.setState({
    pastStates: [...entry.past],
    futureStates: [...entry.future],
  });
  editorDraftHandlers?.restore(entry.editorDraft, carried);
}

/**
 * A commit landed: every ancestor level now holds the definition the host
 * sent. Give each parked history one more entry (the old present to the past,
 * the future cleared). Levels the stash does not hold are ignored.
 */
export function appendInlineAncestorEntries(
  ancestors: readonly InlineProjectionAncestorDefinition[]
): void {
  for (const ancestor of ancestors) {
    const entry = stash[ancestor.level];
    if (!entry) continue;
    const steps = (ancestor.steps ?? []).map((step) => ({
      ...step,
      status: STEP_STATUS.PENDING,
    })) as WorkflowStep[];
    stash[ancestor.level] = {
      ...entry,
      past: [...entry.past, entry.present].slice(-STASH_HISTORY_LIMIT),
      future: [],
      present: {
        ...entry.present,
        steps,
        parallelGroups: ancestor.parallelGroups ?? [],
        finalStep: (ancestor.finalStep as WorkflowStep | undefined) ?? null,
      },
    };
  }
}

/**
 * The client is leaving its projection for `address`, a base the host
 * reloads (null: an unaddressed base restored in place). Park level 0's
 * history for that reload and return it.
 */
export function parkInlineBaseReturn(
  address: WorkflowViewAddress | null
): InlineUndoStashEntry | null {
  const entry = stash[0] ?? null;
  returnToBase = entry ? { entry, address } : null;
  stash = [];
  return entry;
}

/**
 * Take the parked base history. With `loaded`, it is only handed over when
 * that is the view the client was sent to; any other view drops it.
 */
export function takeInlineBaseReturn(
  loaded?: WorkflowViewAddress
): InlineUndoStashEntry | null {
  const parked = returnToBase;
  returnToBase = null;
  if (!parked) return null;
  if (loaded && !areWorkflowAddressesEqual(loaded, parked.address)) return null;
  return parked.entry;
}

/** Forget everything: the host moved the client off its projection. */
export function dropInlineUndoStash(): void {
  stash = [];
  returnToBase = null;
}

/** The base workflow's name for the breadcrumb root (stash level 0), when known. */
export function inlineParentName(): string | null {
  return stash[0]?.displayName ?? null;
}

/**
 * The breadcrumb root's text: the base workflow's own name, or the generic
 * {@link INLINE_PARENT_LABEL} only while no name is known.
 */
export function inlineRootLabel(): string {
  return inlineParentName() ?? INLINE_PARENT_LABEL;
}

/** Test-only: the parked levels. */
export function inlineUndoStashForTests(): readonly InlineUndoStashEntry[] {
  return stash;
}
