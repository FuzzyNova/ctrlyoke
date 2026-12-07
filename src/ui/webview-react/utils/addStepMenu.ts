import type {
  ContextMenuItem,
  ContextMenuSubmenu,
} from "../components/shared/ContextMenu";
import {
  STEP_TYPES,
  STEP_EDITOR_MODE_LABELS,
} from "@root/types/DashboardConstants";
import type { WorkflowStep } from "@root/types/CtrlYokeTypes";
import { getStepKindIconClass } from "./status";

/** The step kinds the Add step menu can start from a blank step. */
export type NewStepKind =
  | typeof STEP_TYPES.PROMPT
  | typeof STEP_TYPES.SCRIPT
  | typeof STEP_TYPES.WORKFLOW;

const NEW_STEP_KIND_ORDER: readonly NewStepKind[] = [
  STEP_TYPES.PROMPT,
  STEP_TYPES.SCRIPT,
  STEP_TYPES.WORKFLOW,
];

const NEW_STEP_LABELS: Record<NewStepKind, string> = {
  [STEP_TYPES.PROMPT]: "New prompt step",
  [STEP_TYPES.SCRIPT]: "New script step",
  [STEP_TYPES.WORKFLOW]: "New sub-workflow step",
};

/**
 * The step a "New … step" row inserts. Each is unfinished on purpose: an empty
 * prompt, an empty script, and an inline workflow with no steps load in a
 * working file with a warning and never run until they are written.
 */
export function buildEmptyStep(kind: NewStepKind): WorkflowStep {
  switch (kind) {
    case STEP_TYPES.PROMPT:
      return { prompt: "" };
    case STEP_TYPES.SCRIPT:
      return { type: STEP_TYPES.SCRIPT, script: "" };
    case STEP_TYPES.WORKFLOW:
      return { type: STEP_TYPES.WORKFLOW, workflow: { steps: [] } };
  }
}

export interface AddStepMenuOptions {
  /** The queue index the new step goes after; -1 for an empty queue. */
  afterIndex: number;
  disabled: boolean;
  disabledTitle?: string;
  onAddStep: (kind: NewStepKind, afterIndex: number) => void;
}

/** The "New … step" rows, shared by every Add step entry point. */
export function buildAddStepMenuItems({
  afterIndex,
  disabled,
  disabledTitle,
  onAddStep,
}: AddStepMenuOptions): ContextMenuItem[] {
  return NEW_STEP_KIND_ORDER.map((kind) => ({
    label: NEW_STEP_LABELS[kind],
    icon: getStepKindIconClass(kind),
    disabled,
    disabledTitle,
    title: STEP_EDITOR_MODE_LABELS[kind].description,
    onClick: () => onAddStep(kind, afterIndex),
  }));
}

/** The same rows behind a drill-in row, for the context menus. */
export function buildAddStepSubmenu(
  label: string,
  options: AddStepMenuOptions
): ContextMenuSubmenu {
  return {
    label,
    icon: "codicon-add",
    disabled: options.disabled,
    disabledTitle: options.disabledTitle,
    submenu: buildAddStepMenuItems(options),
  };
}
