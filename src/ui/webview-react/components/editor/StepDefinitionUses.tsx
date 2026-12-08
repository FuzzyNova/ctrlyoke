import React, { useMemo } from "react";
import {
  countPresetReferences,
  type PresetUsageStep,
} from "@root/types/ConditionPresetUsage";
import { STEP_TYPES } from "@root/types/DashboardConstants";
import { linkedNodeOf } from "@root/types/StepPresetLinks";
import { isWorktreePresetReference } from "@root/types/WorktreePresetResolver";
import { getDeclaredPreset } from "@root/utils/McpNamedPresets";
import { isVariableDefined } from "@root/utils/VariablePlaceholders";
import { stepVariableNames } from "@root/utils/VarSubstitutionWalk";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { editLinkedPreset } from "@utils/linkedStepEditor";
import { defineWorkflowVariable } from "@utils/workflowVars";
import { Button } from "../shared";

type StepRecord = Record<string, unknown>;

const EMPTY_VARS: Readonly<Record<string, string>> = {};

/**
 * The step whose own fields to read: a lane wrapper's linked inline root
 * holds the lane's content, so its fields are the lane's.
 */
function contentNodeOf(step: StepRecord): StepRecord {
  const root = linkedNodeOf(step);
  return root && root !== step ? root : step;
}

/**
 * The condition presets a step's conditions and script refer to (`{ use }`),
 * through the shared usage counter.
 */
export function conditionPresetsUsedBy(step: StepRecord): string[] {
  return Object.keys(
    countPresetReferences({
      steps: [contentNodeOf(step) as unknown as PresetUsageStep],
    })
  );
}

/** The worktree preset an inline child's root `worktree` refers to. */
export function worktreePresetUsedBy(step: StepRecord): string | undefined {
  if (step.type !== STEP_TYPES.WORKFLOW) return undefined;
  const child = step.workflow;
  if (typeof child !== "object" || child === null) return undefined;
  const worktree = (child as { worktree?: unknown }).worktree;
  return isWorktreePresetReference(worktree) ? worktree.use : undefined;
}

/** The `{{name}}` variables a step's own fields refer to. */
export function variablesUsedBy(step: StepRecord): string[] {
  return stepVariableNames(contentNodeOf(step));
}

/** At most this many characters of a variable's value are shown inline. */
const VALUE_PREVIEW_MAX_CHARS = 40;

function previewValue(value: string): string {
  if (value.length === 0) return "(empty)";
  return value.length > VALUE_PREVIEW_MAX_CHARS
    ? `${value.slice(0, VALUE_PREVIEW_MAX_CHARS)}…`
    : value;
}

interface UseRowProps {
  label: React.ReactNode;
  title?: string;
  action?: React.ReactNode;
}

function UseRow({ label, title, action }: UseRowProps) {
  return (
    <li className="flex items-center justify-between gap-2">
      <span className="min-w-0 truncate" title={title}>
        {label}
      </span>
      {action}
    </li>
  );
}

interface StepDefinitionUsesProps {
  /** The step as the editor shows it (a linked step: the saved step). */
  step: StepRecord;
  /** The step preset a linked step follows. */
  linkedPresetName?: string;
  isMobile: boolean;
}

/**
 * The step drawer's Definitions page: the workflow definitions this step
 * uses (its linked step preset, variables, condition and worktree presets),
 * each with a button that opens it on the workflow's Definitions page. A step
 * defines none of these, so the page shows what it inherits, as every other
 * drawer page shows the workflow's value under the step's override.
 */
export const StepDefinitionUses: React.FC<StepDefinitionUsesProps> = ({
  step,
  linkedPresetName,
  isMobile,
}) => {
  const stepPresets = useSettingsStore((s) => s.workflowProperties.stepPresets);
  const vars = useSettingsStore((s) => s.workflowProperties.vars) ?? EMPTY_VARS;
  const variableNames = useMemo(() => variablesUsedBy(step), [step]);
  const conditionNames = useMemo(() => conditionPresetsUsedBy(step), [step]);
  const worktreeName = useMemo(() => worktreePresetUsedBy(step), [step]);
  const stepPresetExists =
    linkedPresetName !== undefined &&
    getDeclaredPreset(stepPresets, linkedPresetName) !== undefined;
  const ui = () => useUiStore.getState();
  const options = { mobile: isMobile };

  const isEmpty =
    linkedPresetName === undefined &&
    variableNames.length === 0 &&
    conditionNames.length === 0 &&
    worktreeName === undefined;
  if (isEmpty) {
    return (
      <p className="text-xs text-description-fg">
        This step doesn&apos;t use any variables or presets.
      </p>
    );
  }

  return (
    <div className="space-y-1" aria-label="This step uses">
      <p className="text-xs font-semibold uppercase text-description-fg">
        This step uses
      </p>
      <ul className="space-y-1 text-xs">
        {linkedPresetName !== undefined && (
          <UseRow
            label={`Step preset: ${linkedPresetName}`}
            action={
              stepPresetExists && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Edit step preset ${linkedPresetName}`}
                  onClick={() => editLinkedPreset(linkedPresetName)}
                >
                  Edit
                </Button>
              )
            }
          />
        )}
        {variableNames.map((name) => {
          const defined = isVariableDefined(vars, name);
          const value = defined ? vars[name]! : undefined;
          return (
            <UseRow
              key={`var:${name}`}
              title={
                defined
                  ? value
                  : `Variable "${name}" isn't defined in this workflow's vars`
              }
              label={
                <>
                  Variable: <span className="font-mono">{`{{${name}}}`}</span>
                  {" = "}
                  {value !== undefined ? (
                    previewValue(value)
                  ) : (
                    <span className="italic text-warning-fg">not defined</span>
                  )}
                </>
              }
              action={
                defined ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Edit variable ${name}`}
                    onClick={() => ui().revealWorkflowVariable(name, options)}
                  >
                    Edit
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Define variable ${name}`}
                    onClick={() => {
                      defineWorkflowVariable(getVsCodeApi(), name);
                      ui().revealWorkflowVariable(name, options);
                    }}
                  >
                    Define
                  </Button>
                )
              }
            />
          );
        })}
        {conditionNames.map((name) => (
          <UseRow
            key={`condition:${name}`}
            label={`Condition preset: ${name}`}
            action={
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Edit condition preset ${name}`}
                onClick={() => ui().revealConditionPresets(name, options)}
              >
                Edit
              </Button>
            }
          />
        ))}
        {worktreeName !== undefined && (
          <UseRow
            label={`Worktree preset: ${worktreeName}`}
            action={
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Edit worktree preset ${worktreeName}`}
                onClick={() =>
                  ui().revealWorktreePresets(worktreeName, options)
                }
              >
                Edit
              </Button>
            }
          />
        )}
      </ul>
    </div>
  );
};
