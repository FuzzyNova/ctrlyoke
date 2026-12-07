import { useEditorStore } from "@store/editorStore";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import {
  useWorkflowStore,
  type WorkflowStep as WebviewWorkflowStep,
} from "@store/workflowStore";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  PREVIEW_SCOPES,
} from "@root/types/DashboardConstants";
import type { ExecutionPreviewEditorSnapshot } from "@root/types/WebviewMessageTypes";
import { buildEditorStep } from "@utils/editorStepBuilder";

/**
 * Open a whole-workflow Dry Run. The extension previews this client's
 * displayed workflow, so callers must only offer it for that workflow.
 */
export function openWorkflowDryRun(): void {
  useExecutionPreviewStore
    .getState()
    .open(
      { kind: PREVIEW_SCOPES.WORKFLOW },
      getExecutionPreviewEditorSnapshot()
    );
}

/**
 * Capture the editor's current step without changing editor or workflow state.
 * The extension overlays this one-shot snapshot on the working definition for
 * the preview request, so drawer edits are visible before Update is pressed.
 */
export function getExecutionPreviewEditorSnapshot():
  ExecutionPreviewEditorSnapshot | undefined {
  const editor = useEditorStore.getState();
  const workflow = useWorkflowStore.getState();
  const { selectionTarget } = editor;

  const isFinalStep = selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP;
  const stepIndex =
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? selectionTarget.index
      : selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT
        ? workflow.steps.length
        : undefined;

  if (!isFinalStep && stepIndex === undefined) return undefined;
  if (!editor.hasContent()) return undefined;

  const existingStep: WebviewWorkflowStep | undefined = isFinalStep
    ? (workflow.finalStep ?? undefined)
    : stepIndex !== undefined
      ? workflow.steps[stepIndex]
      : undefined;

  const step = buildEditorStep(editor, existingStep);
  return {
    step,
    ...(isFinalStep ? { isFinalStep: true } : { stepIndex }),
  };
}
