import React, { useMemo } from "react";
import {
  countPresetReferences,
  type PresetUsageStep,
} from "@root/types/ConditionPresetUsage";
import { linkedNodeOf } from "@root/types/StepPresetLinks";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { editLinkedPreset } from "@utils/linkedStepEditor";
import { Button } from "../shared";

/**
 * The condition presets a step's conditions and script refer to (`{ use }`),
 * through the shared usage counter. A lane wrapper's own fields are not the
 * lane's: its linked inline root holds them.
 */
export function conditionPresetsUsedBy(
  step: Record<string, unknown>
): string[] {
  const root = linkedNodeOf(step);
  const target = root && root !== step ? root : step;
  return Object.keys(
    countPresetReferences({
      steps: [target as unknown as PresetUsageStep],
    })
  );
}

interface LinkedStepUsesProps {
  step: Record<string, unknown>;
  presetName: string;
  isMobile: boolean;
}

/**
 * The step drawer's Definitions page for a linked step: what the step uses,
 * each with Edit. The step preset opens in the editor's `PRESET` target; a
 * condition preset opens the workflow panel on its Condition presets section.
 */
export const LinkedStepUses: React.FC<LinkedStepUsesProps> = ({
  step,
  presetName,
  isMobile,
}) => {
  const stepPresets = useSettingsStore((s) => s.workflowProperties.stepPresets);
  const stepPresetExists =
    getDeclaredPreset(stepPresets, presetName) !== undefined;
  const conditionNames = useMemo(() => conditionPresetsUsedBy(step), [step]);
  return (
    <div className="space-y-1" aria-label="This step uses">
      <p className="text-xs font-semibold uppercase text-description-fg">
        This step uses
      </p>
      <ul className="space-y-1 text-xs">
        <li className="flex items-center justify-between gap-2">
          <span>Step preset: {presetName}</span>
          {stepPresetExists && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Edit step preset ${presetName}`}
              onClick={() => editLinkedPreset(presetName)}
            >
              Edit
            </Button>
          )}
        </li>
        {conditionNames.map((name) => (
          <li key={name} className="flex items-center justify-between gap-2">
            <span>Condition preset: {name}</span>
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Edit condition preset ${name}`}
              onClick={() =>
                useUiStore
                  .getState()
                  .revealConditionPresets(name, { mobile: isMobile })
              }
            >
              Edit
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
};
