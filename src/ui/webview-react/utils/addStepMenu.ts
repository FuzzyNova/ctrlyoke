import type {
  ContextMenuEntry,
  ContextMenuItem,
  ContextMenuSubmenu,
} from "../components/shared/ContextMenu";
import {
  CONDITION_USE_SITES,
  STEP_TYPES,
  STEP_EDITOR_MODE_LABELS,
} from "@root/types/DashboardConstants";
import {
  getStepType,
  type ConditionPreset,
  type WorkflowStep,
} from "@root/types/CtrlYokeTypes";
import type { StepPresetEntry } from "@root/types/StepPresetMaterializer";
import { fittingPresets, type ConditionPresets } from "./conditionPresetUi";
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

/** A favorite workflow the Add step menu offers as a sub-workflow step. */
export interface FavoriteWorkflowOption {
  workflowKey: string;
  name: string;
  /** Absolute source file; absent for a draft-only favorite (inlined on use). */
  originalFile?: string;
}

/** What the preset submenus are built from, and what choosing a row does. */
export interface AddStepPresetMenu {
  /** The effective presets, in lookup order. */
  presets: readonly StepPresetEntry[];
  /** The target workflow's `conditions`, for the script-step references. */
  conditions: ConditionPresets | undefined;
  /**
   * The settings library's condition presets with the built-ins on top
   * (`settingsConditionLibrary`). A name the workflow already declares is
   * shadowed by the workflow's own preset and not offered.
   */
  conditionLibrary?: ConditionPresets;
  onAddPreset: (entry: StepPresetEntry, afterIndex: number) => void;
  /**
   * Inserts `{ type: script, use: name }`. `carry` is the library preset to
   * copy into the workflow's `conditions` in the same write; absent for a
   * preset the workflow already declares.
   */
  onAddConditionScript: (
    name: string,
    afterIndex: number,
    carry?: ConditionPreset
  ) => void;
  /** Favorite lineages other than the insert target, in list order. */
  favorites?: readonly FavoriteWorkflowOption[];
  onAddFavorite?: (
    favorite: FavoriteWorkflowOption,
    afterIndex: number
  ) => void;
  /** Opens the settings page that manages the preset library. */
  onManagePresets?: () => void;
}

export const MANAGE_PRESETS_LABEL = "Manage presets…";

export const PRESET_SUBMENU_LABELS = {
  PROMPT: "Prompt presets",
  SCRIPT: "Script presets",
  WORKFLOW: "Workflow presets",
  CONDITIONS: "Condition presets",
  FAVORITES: "Favorite workflows",
} as const;

/** Prefix of a library condition preset's secondary text: it is copied in. */
const LIBRARY_CONDITION_PREFIX = "From your library";

interface ScriptConditionPreset {
  name: string;
  preset: ConditionPreset;
  /** Set for a library or built-in preset the workflow doesn't declare yet. */
  fromLibrary: boolean;
}

/**
 * Every condition preset a script step can use (`usedAs: any`): the
 * workflow's own first, then the library's (built-ins included) that the
 * workflow doesn't declare under that name. A workflow name shadows a library
 * one even when the workflow's preset doesn't fit, since inserting the library
 * copy would collide with it.
 */
function scriptConditionPresets(
  conditions: ConditionPresets | undefined,
  library: ConditionPresets | undefined
): ScriptConditionPreset[] {
  const own = conditions ?? {};
  const fromWorkflow = fittingPresets(own, CONDITION_USE_SITES.SCRIPT_STEP).map(
    ([name, preset]) => ({ name, preset, fromLibrary: false })
  );
  const fromLibrary = fittingPresets(library, CONDITION_USE_SITES.SCRIPT_STEP)
    .filter(([name]) => !Object.prototype.hasOwnProperty.call(own, name))
    .map(([name, preset]) => ({ name, preset, fromLibrary: true }));
  return [...fromWorkflow, ...fromLibrary];
}

/** Secondary text of a favorite with no file: it is copied in as an inline workflow. */
const FAVORITE_INLINE_DESCRIPTION = "Copied in as an inline workflow";

export interface AddStepMenuOptions {
  /** The queue index the new step goes after; -1 for an empty queue. */
  afterIndex: number;
  disabled: boolean;
  disabledTitle?: string;
  onAddStep: (kind: NewStepKind, afterIndex: number) => void;
  /** Absent means no preset submenus (nothing to offer or not wired). */
  presetMenu?: AddStepPresetMenu;
}

/** Secondary text of a preset row: its description, then harness and model. */
function presetRowDescription(entry: StepPresetEntry): string | undefined {
  const step = entry.preset.step as { harness?: unknown; model?: unknown };
  const where = [step.harness, step.model]
    .filter((value): value is string => typeof value === "string" && !!value)
    .join(" · ");
  return (
    [entry.preset.description, where].filter(Boolean).join(" — ") || undefined
  );
}

function buildPresetRows(
  entries: readonly StepPresetEntry[],
  { afterIndex, disabled, disabledTitle }: AddStepMenuOptions,
  onAddPreset: AddStepPresetMenu["onAddPreset"]
): ContextMenuItem[] {
  return entries.map((entry) => ({
    label: entry.name,
    icon: getStepKindIconClass(getStepType(entry.preset.step)),
    description: presetRowDescription(entry),
    disabled,
    disabledTitle,
    onClick: () => onAddPreset(entry, afterIndex),
  }));
}

/**
 * The preset submenus: Prompt, Script and Workflow presets, each only when it
 * has something to offer. Script presets also lists the condition presets
 * that fit a script step (the workflow's, then the library's), under a heading.
 */
function buildPresetSubmenus(
  options: AddStepMenuOptions,
  presetMenu: AddStepPresetMenu
): ContextMenuEntry[] {
  const { afterIndex, disabled, disabledTitle } = options;
  const byType = (type: NewStepKind) =>
    presetMenu.presets.filter(
      (entry) => getStepType(entry.preset.step) === type
    );
  const submenu = (
    label: string,
    type: NewStepKind,
    submenuItems: ContextMenuEntry[]
  ): ContextMenuSubmenu => ({
    label,
    icon: getStepKindIconClass(type),
    disabled,
    disabledTitle,
    submenu: submenuItems,
  });

  const result: ContextMenuEntry[] = [];
  const prompts = byType(STEP_TYPES.PROMPT);
  if (prompts.length > 0) {
    result.push(
      submenu(
        PRESET_SUBMENU_LABELS.PROMPT,
        STEP_TYPES.PROMPT,
        buildPresetRows(prompts, options, presetMenu.onAddPreset)
      )
    );
  }

  const scripts = byType(STEP_TYPES.SCRIPT);
  const conditionScripts = scriptConditionPresets(
    presetMenu.conditions,
    presetMenu.conditionLibrary
  );
  if (scripts.length > 0 || conditionScripts.length > 0) {
    const items: ContextMenuEntry[] = buildPresetRows(
      scripts,
      options,
      presetMenu.onAddPreset
    );
    if (conditionScripts.length > 0) {
      items.push({
        type: "heading",
        label: PRESET_SUBMENU_LABELS.CONDITIONS,
      });
      for (const { name, preset, fromLibrary } of conditionScripts) {
        items.push({
          label: name,
          icon: getStepKindIconClass(STEP_TYPES.SCRIPT),
          description: fromLibrary
            ? [LIBRARY_CONDITION_PREFIX, preset.script]
                .filter(Boolean)
                .join(" · ")
            : preset.script,
          disabled,
          disabledTitle,
          onClick: () =>
            presetMenu.onAddConditionScript(
              name,
              afterIndex,
              fromLibrary ? preset : undefined
            ),
        });
      }
    }
    result.push(
      submenu(PRESET_SUBMENU_LABELS.SCRIPT, STEP_TYPES.SCRIPT, items)
    );
  }

  const workflows = byType(STEP_TYPES.WORKFLOW);
  const favorites = presetMenu.onAddFavorite
    ? (presetMenu.favorites ?? [])
    : [];
  if (workflows.length > 0 || favorites.length > 0) {
    const items: ContextMenuEntry[] = buildPresetRows(
      workflows,
      options,
      presetMenu.onAddPreset
    );
    if (favorites.length > 0) {
      items.push({ type: "heading", label: PRESET_SUBMENU_LABELS.FAVORITES });
      for (const favorite of favorites) {
        items.push({
          label: favorite.name,
          icon: "codicon-star-full",
          description: favorite.originalFile
            ? favorite.originalFile.split(/[\\/]/).pop()
            : FAVORITE_INLINE_DESCRIPTION,
          disabled,
          disabledTitle,
          onClick: () => presetMenu.onAddFavorite?.(favorite, afterIndex),
        });
      }
    }
    result.push(
      submenu(PRESET_SUBMENU_LABELS.WORKFLOW, STEP_TYPES.WORKFLOW, items)
    );
  }
  return result;
}

/**
 * The "New … step" rows, then the preset submenus after a divider, shared by
 * every Add step entry point. Pure: fed data and callbacks only.
 */
export function buildAddStepMenuItems(
  options: AddStepMenuOptions
): ContextMenuEntry[] {
  const { afterIndex, disabled, disabledTitle, onAddStep, presetMenu } =
    options;
  const items: ContextMenuEntry[] = NEW_STEP_KIND_ORDER.map((kind) => ({
    label: NEW_STEP_LABELS[kind],
    icon: getStepKindIconClass(kind),
    disabled,
    disabledTitle,
    title: STEP_EDITOR_MODE_LABELS[kind].description,
    onClick: () => onAddStep(kind, afterIndex),
  }));
  const presetEntries = presetMenu
    ? buildPresetSubmenus(options, presetMenu)
    : [];
  if (presetEntries.length > 0) {
    items.push({ type: "divider" }, ...presetEntries);
  }
  // Opening settings changes no workflow, so it is never disabled.
  if (presetMenu?.onManagePresets) {
    items.push(
      { type: "divider" },
      {
        label: MANAGE_PRESETS_LABEL,
        icon: "codicon-library",
        disabled: false,
        onClick: presetMenu.onManagePresets,
      }
    );
  }
  return items;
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
