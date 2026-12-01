import {
  CONDITION_ACTIONS,
  INLINE_COPY_PROVENANCE_ACTIONS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import type { InlineCopyProvenanceChange } from "@root/types/WebviewMessageTypes";
import {
  getWorkflowStepText,
  type AuthoredInlineWorkflowDefinition,
  type InlineSubWorkflowDefinition,
  type SubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import type { PropertyValues } from "@store/editorStore";
import { stepEnabledPatch, type StepEnabledValue } from "./wholeValueVariables";

/** The step editor's Workflow-mode values for a sub-workflow step. */
export interface SubWorkflowStepEditorValues {
  /** A workflow file path, or the inline definition the step already holds. */
  workflow: string | InlineSubWorkflowDefinition;
  onFail: string;
  color: SubWorkflowStep["color"];
  enabled: StepEnabledValue;
  promptName: string;
}

export interface SubWorkflowStepPropertyUpdate {
  /**
   * The message's `text`: the workflow path, or the label of an inline
   * definition (which itself travels as `properties.workflow`).
   */
  text: string;
  properties: Record<string, unknown>;
  clearProperties: string[];
}

/**
 * The editor's hold on an inline definition (D13). The step editor never edits
 * the definition: it is opened in its own projection (design §6). The editor
 * keeps the definition as authored so a save writes it back unchanged, and
 * `undefined` for a wrapper that has none yet (its projection is opened
 * pending, and creates it on the first edit).
 */
export interface InlineSubWorkflowEditorShell {
  definition?: AuthoredInlineWorkflowDefinition;
}

/** Start an inline shell, holding `definition` as authored when the step has one. */
export function createInlineSubWorkflowShell(
  definition?: AuthoredInlineWorkflowDefinition
): InlineSubWorkflowEditorShell {
  return definition === undefined ? {} : { definition };
}

/**
 * Whether `shell` holds anything a fresh Inline form does not. A new-step
 * draft with an empty Inline form has nothing to lose.
 */
export function isInlineSubWorkflowShellEdited(
  shell: InlineSubWorkflowEditorShell | null
): boolean {
  return shell?.definition !== undefined;
}

/**
 * The editor fields a sub-workflow step's update is built from. `EditorState`
 * satisfies it, so callers pass the store's state.
 */
export interface SubWorkflowEditorContent {
  subWorkflowPath: string;
  subWorkflowInline: InlineSubWorkflowEditorShell | null;
  subWorkflowOnFail: string;
  /** The draft's copy-source change; see `EditorState.subWorkflowInlineCopy`. */
  subWorkflowInlineCopy?: InlineCopyProvenanceChange | null;
  promptName: string;
  stepEnabled: StepEnabledValue;
  properties: Pick<PropertyValues, "color">;
}

/**
 * Build a sub-workflow step's property update, shared by the editor's
 * save/dispatch paths and the execution preview. A path travels as the
 * message's `text`, like a script's command; an inline definition travels
 * whole as `properties.workflow`, so a save replaces it rather than merging
 * into the one on disk.
 *
 * A same-kind save merges the step's own fields over the step on disk, so a
 * field reset to its default is named in `clearProperties` rather than
 * omitted.
 */
export function getSubWorkflowStepPropertyUpdate(
  editor: SubWorkflowStepEditorValues
): SubWorkflowStepPropertyUpdate {
  const inline =
    typeof editor.workflow === "string" ? undefined : editor.workflow;
  const properties: Record<string, unknown> = {
    type: STEP_TYPES.WORKFLOW,
    ...(inline ? { workflow: inline } : {}),
    ...(editor.onFail !== CONDITION_ACTIONS.STOP_WORKFLOW
      ? { onFail: editor.onFail as SubWorkflowStep["onFail"] }
      : {}),
    ...(editor.color !== undefined ? { color: editor.color } : {}),
    ...stepEnabledPatch(editor.enabled),
  };

  const clearProperties = [
    ...(editor.onFail === CONDITION_ACTIONS.STOP_WORKFLOW ? ["onFail"] : []),
    ...(editor.color === undefined ? ["color"] : []),
    ...(editor.enabled === true ? ["enabled"] : []),
    ...(!editor.promptName.trim() ? ["name"] : []),
  ];

  const text = (
    typeof editor.workflow === "string"
      ? editor.workflow
      : getWorkflowStepText({
          type: STEP_TYPES.WORKFLOW,
          workflow: editor.workflow,
        })
  ).trim();

  return { text, properties, clearProperties };
}

/**
 * The `workflow` value the editor holds: its path, or its inline definition as
 * authored ("" for an Inline form that has no definition yet).
 */
export function getSubWorkflowEditorWorkflow(
  editor: SubWorkflowEditorContent
): string | InlineSubWorkflowDefinition {
  return editor.subWorkflowInline === null
    ? editor.subWorkflowPath
    : (editor.subWorkflowInline.definition ?? "");
}

/**
 * What saving the editor's workflow step tells the host about its copy source
 * (I6), as the `inlineCopy` field of the save message: the draft's own change,
 * and a clear whenever the step is saved in the File form. Undefined keeps the
 * recorded source (edits inside the projection).
 */
export function getSubWorkflowInlineCopyChange(
  editor: SubWorkflowEditorContent
): InlineCopyProvenanceChange | undefined {
  if (editor.subWorkflowInline === null) {
    return { action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR };
  }
  return editor.subWorkflowInlineCopy ?? undefined;
}

/**
 * The copy source a brand-new workflow step (Queue, Run Next, Run) carries: the
 * draft's confirmed copy, and nothing otherwise. A new step has no earlier
 * record to clear, so unlike a save it never sends a `clear`.
 */
export function getSubWorkflowNewStepInlineCopy(
  editor: SubWorkflowEditorContent
): InlineCopyProvenanceChange | undefined {
  const change =
    editor.subWorkflowInline === null
      ? undefined
      : editor.subWorkflowInlineCopy;
  return change?.action === INLINE_COPY_PROVENANCE_ACTIONS.RECORD
    ? change
    : undefined;
}

/**
 * The Workflow-mode property update for the editor's current content: the
 * one call every save, dispatch and preview path makes.
 */
export function getSubWorkflowStepUpdateFromEditor(
  editor: SubWorkflowEditorContent
): SubWorkflowStepPropertyUpdate {
  return getSubWorkflowStepPropertyUpdate({
    workflow: getSubWorkflowEditorWorkflow(editor),
    onFail: editor.subWorkflowOnFail,
    color: editor.properties.color,
    enabled: editor.stepEnabled,
    promptName: editor.promptName,
  });
}
