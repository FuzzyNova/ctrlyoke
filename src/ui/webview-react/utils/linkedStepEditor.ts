/**
 * Step editor actions for a step linked to a step preset
 * (`STEP_PRESET_REFERENCES_PLAN.md` decisions 6 and 8): **Edit preset**,
 * **Unlink**, **Params** and **Relink**. Each is one definition mutation, so
 * each is one undo entry.
 *
 * The preset content of a linked step is read-only in the editor, so every
 * update the editor sends for one is display-only (`linkedDisplayUpdate`):
 * the step's own text and kind, with nothing the host could merge over the
 * expansion.
 */
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  STEP_PRESET_SAVE_TARGETS,
  STEP_TYPES,
  PROMPT_PROPERTIES,
} from "@root/types/DashboardConstants";
import {
  expandLinkedStep,
  type LinkedStepEditState,
} from "@root/types/LinkedStepEditing";
import { linkedNodeOf } from "@root/types/StepPresetLinks";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { useEditorStore, type EditorSelectionTarget } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkflowStore } from "@store/workflowStore";
import { MESSAGE_TYPES } from "../types/messages";
import { openPresetInEditor } from "./presetEditor";
import { postWorkflowDefinitionMutation } from "./workflowMutation";
import { getVsCodeApi } from "@hooks/useVsCodeApi";

type StepRecord = Record<string, unknown>;

/** The step the editor has open, with its slot, or undefined for none. */
export function readEditedStep():
  { target: EditorSelectionTarget; step: StepRecord } | undefined {
  const { selectionTarget, multiSelection } = useEditorStore.getState();
  if (multiSelection) return undefined;
  const workflow = useWorkflowStore.getState();
  const step =
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? workflow.steps[selectionTarget.index]
      : selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? workflow.finalStep
        : undefined;
  return step
    ? { target: selectionTarget, step: step as unknown as StepRecord }
    : undefined;
}

/** The workflow's own step preset of that name, or undefined. */
export function readOwnStepPreset(name: string): StepPreset | undefined {
  return getDeclaredPreset(
    useSettingsStore.getState().workflowProperties.stepPresets,
    name
  );
}

/** The `{ text, properties }` that re-send a step's own content, changing nothing. */
export function linkedDisplayUpdate(step: StepRecord): {
  text: string;
  properties: StepRecord;
} {
  if (typeof step.prompt === "string") {
    return { text: step.prompt, properties: {} };
  }
  if (typeof step.use === "string" || typeof step.script === "string") {
    return typeof step.use === "string"
      ? {
          text: step.use,
          properties: { type: STEP_TYPES.SCRIPT, use: step.use },
        }
      : {
          text: String(step.script ?? ""),
          properties: { type: STEP_TYPES.SCRIPT },
        };
  }
  return {
    text: typeof step.workflow === "string" ? step.workflow : "",
    properties: {
      type: STEP_TYPES.WORKFLOW,
      ...(typeof step.workflow !== "string" ? { workflow: step.workflow } : {}),
    },
  };
}

/** Send one update of the open step: its own content plus `extra` properties. */
function sendLinkedStepUpdate(
  target: EditorSelectionTarget,
  step: StepRecord,
  options: {
    content?: { text: string; properties: StepRecord };
    properties?: StepRecord;
    clearProperties?: string[];
    /** The display name to write; the step's own when omitted. */
    name?: string;
  }
): void {
  const { text, properties } = options.content ?? linkedDisplayUpdate(step);
  const merged = { ...properties, ...options.properties };
  const name = options.name ?? (typeof step.name === "string" ? step.name : "");
  const vscode = getVsCodeApi();
  if (target.kind === FINAL_STEP_PHASES.QUEUE) {
    postWorkflowDefinitionMutation(vscode, {
      type: MESSAGE_TYPES.UPDATE_PROMPT,
      index: target.index,
      text,
      properties: merged,
      clearProperties: options.clearProperties ?? [],
      promptName: name,
    });
  } else if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
    const contentKey =
      [
        PROMPT_PROPERTIES.PROMPT,
        PROMPT_PROPERTIES.USE,
        PROMPT_PROPERTIES.SCRIPT,
      ].find((key) => typeof step[key] === "string") ??
      PROMPT_PROPERTIES.WORKFLOW_REF;
    postWorkflowDefinitionMutation(vscode, {
      type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      finalStep: {
        ...merged,
        [contentKey]: text,
        ...(name ? { name } : {}),
      },
      clearProperties: options.clearProperties ?? [],
    });
  }
}

/** **Edit preset**: open the linked preset in the editor's `PRESET` target. */
export function editLinkedPreset(presetName: string): boolean {
  const preset = readOwnStepPreset(presetName);
  if (!preset) return false;
  openPresetInEditor(STEP_PRESET_SAVE_TARGETS.WORKFLOW, presetName, preset);
  return true;
}

/**
 * **Unlink**: the open step becomes an ordinary step with the same content.
 * The host drops the marker, so the step is written in full from then on.
 */
export function unlinkOpenStep(): void {
  const open = readEditedStep();
  if (!open) return;
  const node = linkedNodeOf(open.step);
  if (node && node !== open.step) {
    // A lane keeps its marker on the inline root: send the root without it.
    const { presetLink: _marker, ...root } = node;
    void _marker;
    sendLinkedStepUpdate(open.target, { ...open.step, workflow: root }, {});
  } else {
    sendLinkedStepUpdate(open.target, open.step, {
      clearProperties: [PROMPT_PROPERTIES.PRESET_LINK],
    });
  }
  useEditorStore.getState().cancelEdit();
}

const DISPLAY_KEYS = [
  PROMPT_PROPERTIES.NAME,
  PROMPT_PROPERTIES.ENABLED,
  PROMPT_PROPERTIES.COLOR,
] as const;

/** Step keys that are not preset content: display, identity, view and marker. */
const NON_CONTENT_STEP_KEYS: readonly string[] = [
  ...DISPLAY_KEYS,
  PROMPT_PROPERTIES.ID,
  PROMPT_PROPERTIES.RUNTIME,
  PROMPT_PROPERTIES.RESOLVED_WORKFLOW,
  PROMPT_PROPERTIES.PRESET_LINK,
  "status",
  "details",
];

/**
 * Link the open step to `presetName` again with `params`: the step is replaced
 * by the preset's expansion (which carries the marker). Used by **Params**
 * (same preset, new values) and **Relink**. The step's own display overrides
 * (`name`, `enabled`, `color` that differ from what its preset gave) are kept,
 * and content fields the step has but the new expansion lacks are cleared, so
 * the stored step matches the expansion and stays linked. Returns false when
 * the preset no longer resolves with those params.
 */
export function relinkOpenStep(
  state: Pick<LinkedStepEditState, "preset">,
  params: Readonly<Record<string, string>> | undefined
): boolean {
  const open = readEditedStep();
  if (!open) return false;
  const settings = useSettingsStore.getState().workflowProperties;
  const scope = {
    stepPresets: settings.stepPresets,
    conditions: settings.conditions,
  };
  // What the preset gives on its own: an own display value is an override only
  // when it differs from this (or from the live marker's record of it).
  const bare = expandLinkedStep({ preset: state.preset, params }, scope);
  if (!bare) return false;
  const liveLink = linkedNodeOf(open.step)?.presetLink;
  const baseline = (liveLink?.inherited ??
    bare.presetLink.inherited ??
    {}) as Record<string, unknown>;
  const bareContent = bare as StepRecord;
  const display = Object.fromEntries(
    DISPLAY_KEYS.flatMap((key) => {
      const value = open.step[key];
      return value !== undefined &&
        value !== baseline[key] &&
        value !== bareContent[key]
        ? [[key, value]]
        : [];
    })
  );
  const expanded = expandLinkedStep(
    { preset: state.preset, params, ...display },
    scope
  );
  if (!expanded) return false;
  const {
    presetLink,
    _runtime: _runtimeOmitted,
    id: _id,
    status: _status,
    details: _details,
    ...content
  } = expanded as StepRecord & { presetLink: unknown };
  void _runtimeOmitted;
  void _id;
  void _status;
  void _details;
  const stale = Object.keys(open.step).filter(
    (key) => !NON_CONTENT_STEP_KEYS.includes(key) && !(key in content)
  );
  const { text, properties } = linkedDisplayUpdate(content);
  sendLinkedStepUpdate(open.target, content, {
    content: {
      text,
      properties: { ...content, ...properties, presetLink },
    },
    clearProperties: stale,
  });
  return true;
}

const DISPLAY_FIELD_KEYS: readonly string[] = [
  PROMPT_PROPERTIES.ENABLED,
  PROMPT_PROPERTIES.COLOR,
];

/**
 * **Update** of a linked step: only its display fields (`name`, `enabled`,
 * `color`) can have changed, since the preset content is read-only. The step's
 * own content is sent back unchanged, so it stays linked. Returns false when no
 * linked step is open.
 */
export function saveLinkedStepDisplay(values: {
  name: string;
  properties: StepRecord;
  clearProperties: readonly string[];
}): boolean {
  const open = readEditedStep();
  if (!open) return false;
  const properties = Object.fromEntries(
    Object.entries(values.properties).filter(([key]) =>
      DISPLAY_FIELD_KEYS.includes(key)
    )
  );
  const name = values.name.trim();
  sendLinkedStepUpdate(open.target, open.step, {
    properties,
    clearProperties: [
      ...values.clearProperties.filter((key) =>
        DISPLAY_FIELD_KEYS.includes(key)
      ),
      ...(name ? [] : [PROMPT_PROPERTIES.NAME]),
    ],
    name,
  });
  return true;
}

/**
 * What **Send** and **Queue** post for a linked step: its own content and a
 * claim that it is linked. The host never trusts the claim: it recomputes the
 * marker from what arrives and keeps the link only where the target
 * definition's preset expands to the same content (`adoptLinkedSteps`), so an
 * unchanged step stays linked and anything else arrives as an ordinary step.
 */
export function linkedExecuteUpdate(): {
  text: string;
  properties: StepRecord;
} | null {
  const open = readEditedStep();
  const node = open ? linkedNodeOf(open.step) : undefined;
  if (!open || !node) return null;
  // A lane's marker rides inside its inline root, which goes out as it is.
  if (node !== open.step) return linkedDisplayUpdate(open.step);
  const link = open.step.presetLink;
  if (typeof link !== "object" || link === null) return null;
  const {
    presetLink,
    _runtime: _runtimeOmitted,
    id: _id,
    status: _status,
    details: _details,
    name: _name,
    ...content
  } = open.step as StepRecord & { presetLink: StepRecord };
  void _runtimeOmitted;
  void _id;
  void _status;
  void _details;
  void _name;
  const { text, properties } = linkedDisplayUpdate(open.step);
  return {
    text,
    properties: {
      ...content,
      ...properties,
      presetLink: {
        preset: presetLink.preset,
        params: presetLink.params,
        inherited: presetLink.inherited,
      },
    },
  };
}
