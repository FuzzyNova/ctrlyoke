import { useEditorStore } from "@store/editorStore";
import type { WorkflowStep as WebviewWorkflowStep } from "@store/workflowStore";
import { STEP_TYPES } from "@root/types/DashboardConstants";
import type {
  PromptStep,
  WorkflowStep,
  ScriptStep,
  ScriptStepReference,
  SubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import {
  assertNever,
  isPromptStep,
  isScriptStep,
  isSubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import { buildPropertyUpdateValues } from "@utils/promptPropertyValues";
import { getScriptStepUpdateFromEditor } from "@utils/scriptStepProperties";
import {
  getSubWorkflowEditorWorkflow,
  getSubWorkflowStepUpdateFromEditor,
} from "@utils/subWorkflowStepProperties";

type EditorSnapshotState = ReturnType<typeof useEditorStore.getState>;

/**
 * Overlay a property update on a saved step the way the host applies it: set
 * properties win, and keys in `clearProperties` or set to null are removed.
 */
function applyStepUpdate<T extends WorkflowStep>(
  base: T,
  update: { properties: Record<string, unknown>; clearProperties: string[] },
  content: Partial<T>,
  promptName: string
): T {
  const step = {
    ...base,
    ...update.properties,
    ...content,
    ...(promptName.trim() ? { name: promptName.trim() } : {}),
  } as Record<string, unknown>;
  for (const property of update.clearProperties) delete step[property];
  if (!promptName.trim()) delete step.name;
  for (const [key, value] of Object.entries(step)) {
    if (value === null) delete step[key];
  }
  return step as unknown as T;
}

/**
 * The step the editor currently shows, built over `existingStep` (the saved
 * step being edited, when there is one) the way a save builds it: fields the
 * editor sets win, fields it cleared are removed. Pure over `editor`.
 */
export function buildEditorStep(
  editor: EditorSnapshotState,
  existingStep: WebviewWorkflowStep | undefined
): WorkflowStep {
  switch (editor.stepType) {
    case STEP_TYPES.SCRIPT: {
      // A reference step holds no script; only its step fields are overlaid.
      const base: ScriptStep | ScriptStepReference =
        existingStep && isScriptStep(existingStep)
          ? existingStep
          : editor.scriptUse !== undefined
            ? { type: STEP_TYPES.SCRIPT, use: editor.scriptUse }
            : { type: STEP_TYPES.SCRIPT, script: "" };
      const step = applyStepUpdate(
        base,
        getScriptStepUpdateFromEditor(editor),
        editor.scriptUse !== undefined ? {} : { script: editor.scriptCommand },
        editor.promptName
      );
      return step;
    }
    case STEP_TYPES.PROMPT:
      break;
    case STEP_TYPES.WORKFLOW: {
      // A file reference or an inline definition, built as a save builds it.
      const base: SubWorkflowStep =
        existingStep && isSubWorkflowStep(existingStep)
          ? existingStep
          : { type: STEP_TYPES.WORKFLOW, workflow: "" };
      const step = applyStepUpdate(
        base,
        getSubWorkflowStepUpdateFromEditor(editor),
        { workflow: getSubWorkflowEditorWorkflow(editor) },
        editor.promptName
      );
      return step;
    }
    default:
      assertNever(editor.stepType);
  }

  const base: PromptStep =
    existingStep && isPromptStep(existingStep)
      ? (existingStep as PromptStep)
      : { prompt: "" };
  // The same values Update sends, so a save persists what Update would.
  const update = buildPropertyUpdateValues(editor.properties, {
    includeNullsForDefaults: true,
    promptText: editor.promptText,
    enabled: editor.stepEnabled,
  });
  return applyStepUpdate(
    base,
    update,
    { prompt: editor.promptText },
    editor.promptName
  );
}
