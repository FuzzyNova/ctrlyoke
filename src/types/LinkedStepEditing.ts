/**
 * What the step editor needs to know about a step that is linked to a step
 * preset (`STEP_PRESET_REFERENCES_PLAN.md` decisions 6 and 8): whether its
 * preset content is locked, which preset and params it carries, and the one
 * expansion the editor uses for **Params** and **Relink**.
 *
 * Pure and webview-safe. The expansion is the same `expandStepPresetReferences`
 * the read boundary runs, so an edit made here can never disagree with how the
 * file reads back.
 */
import type {
  ConditionPreset,
  PresetLink,
  StartedPresetLink,
  StepPreset,
} from "./CtrlYokeTypes";
import {
  INLINE_ID_FORMAT,
  PROMPT_PROPERTIES,
  STEP_TYPES,
} from "./DashboardConstants";
import {
  expandStepPresetReferences,
  isLinkedStep,
  linkedNodeOf,
} from "./StepPresetLinks";
import { isRecord } from "../utils/JsonTypeGuards";

export const LINKED_STEP_EDIT_KINDS = {
  /** A pending step that follows its preset (`presetLink`). */
  LINKED: "linked",
  /** A step that started, or was rewound after starting (`_runtime.presetLink`). */
  FROZEN: "frozen",
} as const;

export type LinkedStepEditKind =
  (typeof LINKED_STEP_EDIT_KINDS)[keyof typeof LINKED_STEP_EDIT_KINDS];

export interface LinkedStepEditState {
  readonly kind: LinkedStepEditKind;
  readonly preset: string;
  readonly params?: Readonly<Record<string, string>>;
  /**
   * Frozen only: the step has no attempt of its own any more (it was rewound),
   * so it can be linked again. A step that ran stays frozen.
   */
  readonly pending: boolean;
}

/** The maps an expansion resolves against: the workflow's own. */
export interface LinkedStepScope {
  readonly stepPresets?: Readonly<Record<string, StepPreset>>;
  readonly conditions?: Readonly<Record<string, ConditionPreset>>;
}

function startedLinkOf(step: unknown): StartedPresetLink | undefined {
  if (!isRecord(step)) return undefined;
  const runtime = step[PROMPT_PROPERTIES.RUNTIME];
  if (!isRecord(runtime)) return undefined;
  const link = runtime.presetLink;
  return isRecord(link) && typeof link.preset === "string"
    ? (link as unknown as StartedPresetLink)
    : undefined;
}

/**
 * How the editor treats `step`, or undefined for an ordinary step. An
 * unresolved placeholder is not offered the banner: it has no preset content
 * to lock, and the unfinished-step warning already names the problem.
 */
export function getLinkedStepEditState(
  step: unknown
): LinkedStepEditState | undefined {
  if (!isRecord(step)) return undefined;
  // A lane wrapper is linked through its single-step inline root.
  const node = linkedNodeOf(step);
  if (node) {
    const link: PresetLink = node.presetLink;
    if (link.unresolved !== undefined) return undefined;
    return {
      kind: LINKED_STEP_EDIT_KINDS.LINKED,
      preset: link.preset,
      ...(link.params ? { params: link.params } : {}),
      pending: true,
    };
  }
  const started = startedLinkOf(step);
  if (!started) return undefined;
  const runtime = step[PROMPT_PROPERTIES.RUNTIME] as Record<string, unknown>;
  // A rewound lane has no expansion of its own to link again (Relink is for
  // the step's own content).
  const pending =
    step[PROMPT_PROPERTIES.STEP_TYPE] !== STEP_TYPES.WORKFLOW &&
    Object.keys(runtime).every(
      (key) => key === INLINE_ID_FORMAT.STEP_ID_KEY || key === "presetLink"
    );
  return {
    kind: LINKED_STEP_EDIT_KINDS.FROZEN,
    preset: started.preset,
    ...(started.params ? { params: started.params } : {}),
    pending,
  };
}

/** Whether the editor shows the step's preset content read-only. */
export function isLinkedStepContentLocked(step: unknown): boolean {
  return getLinkedStepEditState(step)?.kind === LINKED_STEP_EDIT_KINDS.LINKED;
}

/**
 * The step a reference to `preset` with `params` expands to in `scope`, with
 * its `presetLink` marker and the step's display fields, or undefined when it
 * can't be resolved (the preset is gone, or a required param is missing).
 * Used for **Params** (same preset, new values) and **Relink**.
 */
export function expandLinkedStep(
  reference: {
    readonly preset: string;
    readonly params?: Readonly<Record<string, string>>;
    readonly name?: string;
    readonly enabled?: boolean;
    readonly color?: string;
  },
  scope: LinkedStepScope
): (Record<string, unknown> & { presetLink: PresetLink }) | undefined {
  const container = {
    [PROMPT_PROPERTIES.STEPS]: [
      {
        [PROMPT_PROPERTIES.PRESET]: reference.preset,
        ...(reference.params && Object.keys(reference.params).length > 0
          ? { [PROMPT_PROPERTIES.PARAMS]: { ...reference.params } }
          : {}),
        ...(reference.name !== undefined ? { name: reference.name } : {}),
        ...(reference.enabled !== undefined
          ? { enabled: reference.enabled }
          : {}),
        ...(reference.color !== undefined ? { color: reference.color } : {}),
      },
    ],
    ...(scope.stepPresets ? { stepPresets: scope.stepPresets } : {}),
    ...(scope.conditions ? { conditions: scope.conditions } : {}),
  };
  const expanded = expandStepPresetReferences(container);
  const step = (expanded.steps as unknown[])[0];
  if (!isLinkedStep(step) || step.presetLink.unresolved !== undefined) {
    return undefined;
  }
  return step;
}
