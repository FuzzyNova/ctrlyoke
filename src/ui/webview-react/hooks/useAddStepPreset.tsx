import { useCallback, useState } from "react";
import { useSettingsStore } from "@store/settingsStore";
import {
  DEFAULT_ERROR_BEHAVIOR_RETRIES,
  INSERT_STEP_SOURCES,
  STEP_TYPES,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import {
  materializeStepPreset,
  type StepPresetEntry,
} from "@root/types/StepPresetMaterializer";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { notifyUser } from "@utils/notifyUser";
import { StepPresetParamsModal } from "../components/workflow/StepPresetParamsModal";
import { selectInsertedStep } from "@utils/insertStepAndWait";
import { useInsertStep } from "./useInsertStep";

interface PendingPreset {
  entry: StepPresetEntry;
  afterIndex: number;
}

/**
 * Inserts step presets into the queue for the Add step menu.
 *
 * A preset is copied in when it is used (decision 1 of the step presets
 * plan): `materializeStepPreset` runs here in the webview, and the step goes
 * through `INSERT_WORKFLOW_STEP` with the carried-conditions patch, so one undo
 * removes both. Nothing runs. The new step is selected but not focused: the
 * author usually just wants it in the queue.
 *
 * A preset with params opens the **Add "<name>"** form first; `paramsModal`
 * must be rendered by the caller.
 */
export function useAddStepPreset() {
  const insertStep = useInsertStep();
  const [pending, setPending] = useState<PendingPreset | null>(null);

  const insertPreset = useCallback(
    (
      entry: StepPresetEntry,
      afterIndex: number,
      params?: Record<string, string>
    ) => {
      const state = useSettingsStore.getState();
      try {
        const { step, conditionsPatch } = materializeStepPreset(entry.preset, {
          params,
          name: entry.name,
          workflowConditions: state.workflowProperties.conditions,
          defaultMaxRetries:
            state.globalSettings.defaultEndCondition?.maxRetries ??
            DEFAULT_ERROR_BEHAVIOR_RETRIES,
        });
        insertStep({
          afterIndex,
          step,
          source: INSERT_STEP_SOURCES.PRESET,
          conditions: conditionsPatch,
          onInserted: selectInsertedStep,
        });
      } catch (error) {
        notifyUser(
          error instanceof Error ? error.message : String(error),
          USER_FEEDBACK_SEVERITY.ERROR
        );
      }
    },
    [insertStep]
  );

  const addPreset = useCallback(
    (entry: StepPresetEntry, afterIndex: number) => {
      if (Object.keys(entry.preset.params ?? {}).length > 0) {
        setPending({ entry, afterIndex });
        return;
      }
      insertPreset(entry, afterIndex);
    },
    [insertPreset]
  );

  /**
   * A script step that refers to a condition preset. A library preset
   * (`carry`) is copied into the workflow's `conditions` in the same write, so
   * the reference never dangles and one undo removes both.
   */
  const addConditionScript = useCallback(
    (name: string, afterIndex: number, carry?: ConditionPreset) => {
      insertStep({
        afterIndex,
        step: { type: STEP_TYPES.SCRIPT, use: name },
        source: INSERT_STEP_SOURCES.PRESET,
        ...(carry ? { conditions: { [name]: carry } } : {}),
        onInserted: selectInsertedStep,
      });
    },
    [insertStep]
  );

  const paramsModal = pending ? (
    <StepPresetParamsModal
      presetName={pending.entry.name}
      params={pending.entry.preset.params ?? {}}
      onClose={() => setPending(null)}
      onSubmit={(values) => {
        const { entry, afterIndex } = pending;
        setPending(null);
        insertPreset(entry, afterIndex, values);
      }}
    />
  ) : null;

  return { addPreset, addConditionScript, paramsModal };
}
