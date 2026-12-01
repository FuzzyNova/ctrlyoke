/**
 * The step editor's side of opening an inline workflow (design §6): the
 * messages that open a projection for the wrapper being edited, and what the
 * editor does with the draft it parks while the projection is open.
 *
 * Opening writes nothing. A **new** wrapper opens `pending`, carrying the
 * wrapper fields and where the step editor would add the step; the host
 * creates it on the first edit inside. An **existing** wrapper opens by its
 * segment: its `stepId` (a positional key inside a projection), or
 * `finalStep`.
 */
import {
  isSubWorkflowStep,
  type AuthoredInlineWorkflowDefinition,
  type InlinePathSegment,
  type InlinePendingWrapper,
  type SubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import type { OpenInlineProjectionMessage } from "@root/types/WebviewMessageTypes";
import {
  captureInlineEditorDraft,
  restoreInlineEditorDraft,
  useEditorStore,
  type InlineEditorDraft,
} from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  createInlineSubWorkflowShell,
  getSubWorkflowStepUpdateFromEditor,
} from "./subWorkflowStepProperties";

interface PostsMessages {
  postMessage: (message: unknown) => void;
}

/** What the workflow looked like when a pending wrapper was opened, to tell later whether it was written. */
export interface InlineOpenOrigin {
  placement: InlinePendingWrapper["placement"];
  stepCountBefore: number;
}

/** The step-editor draft parked in the undo stash while a frame is open. */
export interface InlineEditorStash {
  draft: InlineEditorDraft;
  /** Set when the draft was opened as a pending (new) inline workflow. */
  origin: InlineOpenOrigin | null;
}

let pendingOrigin: InlineOpenOrigin | null = null;

/**
 * The segment that names the step the editor is showing, or undefined when it
 * is a new step (it has no wrapper yet) or the step is not found.
 */
export function editedWrapperSegment(): InlinePathSegment | undefined {
  const { selectionTarget } = useEditorStore.getState();
  if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP) {
    return useWorkflowStore.getState().finalStep
      ? STEP_KEY_FORMAT.FINAL_STEP
      : undefined;
  }
  if (selectionTarget.kind !== FINAL_STEP_PHASES.QUEUE) return undefined;
  return useWorkflowStore.getState().steps[selectionTarget.index]?._runtime
    ?.stepId;
}

/** Where a pending wrapper is added: the end of the queue, or in place of the final step. */
function pendingPlacement(): InlinePendingWrapper["placement"] {
  const { selectionTarget } = useEditorStore.getState();
  if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP)
    return { finalStep: true };
  if (selectionTarget.kind === FINAL_STEP_PHASES.QUEUE) {
    const segment = editedWrapperSegment();
    if (!segment) throw new Error("The selected step no longer exists");
    return { replaceSegment: segment };
  }
  return { afterIndex: useWorkflowStore.getState().steps.length - 1 };
}

function openMessage(
  fields: Pick<OpenInlineProjectionMessage, "segment" | "pending">
): OpenInlineProjectionMessage {
  return {
    type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
    from: useUiStore.getState().displayedViewAddress,
    ...fields,
  };
}

/** **New inline workflow**: open an empty projection for the step being drafted. */
export function openNewInlineWorkflow(vscode: PostsMessages): void {
  const { properties } = getSubWorkflowStepUpdateFromEditor(
    useEditorStore.getState()
  );
  const name = useEditorStore.getState().promptName.trim();
  const wrapperFields: InlinePendingWrapper["wrapperFields"] = {
    ...(name ? { name } : {}),
    ...(properties.color !== undefined
      ? { color: properties.color as SubWorkflowStep["color"] }
      : {}),
    ...(properties.enabled !== undefined
      ? { enabled: properties.enabled as SubWorkflowStep["enabled"] }
      : {}),
    ...(properties.onFail !== undefined
      ? { onFail: properties.onFail as SubWorkflowStep["onFail"] }
      : {}),
  };
  const placement = pendingPlacement();
  pendingOrigin = {
    placement,
    stepCountBefore: useWorkflowStore.getState().steps.length,
  };
  vscode.postMessage(openMessage({ pending: { wrapperFields, placement } }));
}

/** **Edit inline workflow →**: open the projection of the wrapper being edited. */
export function openInlineWorkflowStep(
  vscode: PostsMessages,
  segment: InlinePathSegment
): void {
  pendingOrigin = null;
  vscode.postMessage(openMessage({ segment }));
}

/** Park the editor's draft (called as a frame opens). The pending origin is spent by it. */
export function captureInlineEditorStash(): InlineEditorStash {
  const origin = pendingOrigin;
  pendingOrigin = null;
  return { draft: captureInlineEditorDraft(), origin };
}

/** The inline definition `step` holds, or undefined for any other step. */
function inlineDefinitionOf(
  step: WorkflowStep | null | undefined
): AuthoredInlineWorkflowDefinition | undefined {
  if (!step || !isSubWorkflowStep(step)) return undefined;
  return typeof step.workflow === "string" ? undefined : step.workflow;
}

/**
 * Put the parked draft back after Back. A pending wrapper that a commit wrote
 * is the added step now, so the editor shows that step instead of a new-step
 * draft that would add it twice. An existing wrapper's draft takes the
 * definition the parent holds now, since edits inside the projection changed
 * it after the draft was parked.
 */
export function restoreInlineEditorStash(stash: InlineEditorStash): void {
  const { steps, finalStep } = useWorkflowStore.getState();
  const { draft, origin } = stash;
  restoreInlineEditorDraft(draft);

  if (origin) {
    const addedIndex =
      "finalStep" in origin.placement
        ? -1
        : "replaceSegment" in origin.placement
          ? steps.findIndex(
              (step) =>
                step._runtime?.stepId ===
                (origin.placement as { replaceSegment: string }).replaceSegment
            )
          : steps.length > origin.stepCountBefore
            ? origin.placement.afterIndex + 1
            : undefined;
    const added =
      addedIndex === undefined ||
      (addedIndex < 0 && !("finalStep" in origin.placement))
        ? undefined
        : addedIndex < 0
          ? finalStep
          : steps[addedIndex];
    if (addedIndex !== undefined && added && inlineDefinitionOf(added)) {
      useEditorStore.getState().resetEditor();
      useEditorStore.setState({ pendingEdits: draft.pendingEdits });
      useEditorStore.getState().enterEditMode(addedIndex, added, false);
    }
    return;
  }

  const { selectionTarget } = draft;
  if (selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT) return;
  const current =
    selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
      ? finalStep
      : steps[selectionTarget.index];
  const definition = inlineDefinitionOf(current);
  if (current && definition && draft.stepType === STEP_TYPES.WORKFLOW) {
    useEditorStore.setState({
      subWorkflowInline: createInlineSubWorkflowShell(definition),
      originalPromptData: current,
    });
  }
}
