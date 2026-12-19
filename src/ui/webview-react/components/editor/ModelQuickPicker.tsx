import {
  INHERIT_DEFAULT_OPTION,
  PICKER_SHORTCUT_TARGETS,
  QUICK_PICKER_TARGETS,
  QUICK_PICKER_TARGET_KEYS,
} from "@root/types/DashboardConstants";
import React from "react";
import {
  useEditorStore,
  getBulkDisplayValue,
  MIXED_VALUE,
  BULK_MIXED_OPTION,
} from "../../store/editorStore";
import { useWorkflowStore } from "../../store/workflowStore";
import {
  layeredWorkflowProperties,
  useSettingsStore,
  type ModelOption,
} from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { type HarnessId } from "../../types/messages";
import { FOOTER_PICKERS } from "../../types/messages";
import { useModelDropdownHiding } from "../../hooks/useModelDropdownHiding";
import { useQuickPickerTarget } from "../../hooks/useQuickPickerTarget";
import { useWorkflowPropertyUpdater } from "../../hooks/useWorkflowPropertyUpdater";
import { CustomSelect } from "../shared";
import { FooterQuickPicker } from "./FooterQuickPicker";
import { harnessScopedFallbackLabel } from "../../utils/harnessScopedFallback";
import { modelSummaryLabel } from "../../utils/modelLabels";
import { Icon } from "../shared/Icon";

const NO_MODELS: readonly ModelOption[] = [];

interface ModelQuickPickerProps {
  isNarrow: boolean;
  showLabel: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

export const ModelQuickPicker: React.FC<ModelQuickPickerProps> = ({
  isNarrow,
  showLabel,
  disabled = false,
  disabledReason,
}) => {
  const properties = useEditorStore((s) => s.properties);
  const multiSelection = useEditorStore((s) => s.multiSelection);
  const bulkPatch = useEditorStore((s) => s.bulkPatch);
  const clearBulkPatchField = useEditorStore((s) => s.clearBulkPatchField);
  const steps = useWorkflowStore((s) => s.steps);
  const modelValue = multiSelection
    ? getBulkDisplayValue({ multiSelection, bulkPatch }, steps, "model")
    : properties.model;
  const setProperty = useEditorStore((s) => s.setProperty);
  const modelOptionsByHarness = useSettingsStore((s) => s.modelOptions);
  const workflowHarness = useSettingsStore((s) => s.getEffectiveHarness());
  const hasWorkflowModel = useSettingsStore(
    (s) => layeredWorkflowProperties(s).model !== undefined
  );
  const footerOpenPicker = useUiStore((s) => s.footerOpenPicker);
  const setFooterOpenPicker = useUiStore((s) => s.setFooterOpenPicker);
  const { target, canChooseTarget, setTarget } = useQuickPickerTarget(
    QUICK_PICKER_TARGET_KEYS.HARNESS_MODEL
  );
  const { updateWorkflowProperty } = useWorkflowPropertyUpdater();
  const isWorkflowTarget = target === QUICK_PICKER_TARGETS.WORKFLOW;
  const isOpen = footerOpenPicker === FOOTER_PICKERS.MODEL;
  const close = () => setFooterOpenPicker(null);

  // The prompt's effective harness drives the trigger; the popup lists the
  // models of the harness its target runs on.
  const resolvedHarness = (properties.harness ?? workflowHarness) as HarnessId;
  const listHarness = isWorkflowTarget ? workflowHarness : resolvedHarness;
  const models = modelOptionsByHarness[listHarness] ?? NO_MODELS;
  const triggerModels = modelOptionsByHarness[resolvedHarness] ?? NO_MODELS;
  const modelHiding = useModelDropdownHiding(listHarness, models);

  const resolvedModelValue = useSettingsStore((s) =>
    s.getEffectiveModel(resolvedHarness)
  );
  const workflowModel = useSettingsStore((s) => s.getEffectiveModel());
  const resolvedModelLabel = modelSummaryLabel(
    resolvedModelValue,
    triggerModels
  );
  const defaultModelLabel = harnessScopedFallbackLabel(
    resolvedHarness,
    workflowHarness,
    resolvedModelLabel || "None"
  );

  const valueLabel =
    modelValue === MIXED_VALUE
      ? "(mixed)"
      : modelValue
        ? modelSummaryLabel(modelValue, triggerModels)
        : resolvedModelLabel || "None";

  const isOverride = properties.model !== undefined;
  // A workflow model applies only to a prompt on the workflow's harness.
  const isWorkflowValue =
    !isOverride && hasWorkflowModel && resolvedHarness === workflowHarness;

  const modelOptions =
    models.length === 0
      ? [{ value: "", label: "Loading models...", disabled: true }]
      : models.map((m) => ({
          value: m.value,
          label: m.label,
          description: m.description,
        }));

  return (
    <FooterQuickPicker
      isNarrow={isNarrow}
      showLabel={showLabel}
      icon={
        <Icon
          name="robot"
          className={`codicon-sm transition-opacity ${isOverride ? "text-focus-border" : isWorkflowValue ? "" : "opacity-40"}`}
        />
      }
      valueLabel={valueLabel}
      isOverride={isOverride}
      isWorkflowValue={isWorkflowValue}
      isOpen={isOpen}
      onToggle={() => setFooterOpenPicker(isOpen ? null : "model")}
      onClose={close}
      title={
        isWorkflowValue ? `Workflow model: ${valueLabel}` : "Model override"
      }
      heading="Model"
      target={target}
      onTargetChange={canChooseTarget ? setTarget : undefined}
      popupMinWidth="260px"
      disabled={disabled}
      disabledReason={disabledReason}
      shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_MODEL}
    >
      {isWorkflowTarget ? (
        <CustomSelect
          key={target}
          shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_MODEL}
          onRequestClose={close}
          value={workflowModel}
          onChange={(v) => {
            updateWorkflowProperty("model", v);
            close();
          }}
          schemaPath="model"
          options={modelOptions}
          {...modelHiding}
          nonHideableValues={[""]}
          dropdownMaxHeight="300px"
          inline={true}
        />
      ) : (
        <CustomSelect
          key={target}
          shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_MODEL}
          onRequestClose={close}
          value={
            modelValue === MIXED_VALUE
              ? BULK_MIXED_OPTION
              : (modelValue ?? INHERIT_DEFAULT_OPTION)
          }
          onChange={(v) => {
            if (v === BULK_MIXED_OPTION) clearBulkPatchField("model");
            else
              setProperty(
                "model",
                v === INHERIT_DEFAULT_OPTION ? undefined : v
              );
            close();
          }}
          schemaPath="model"
          options={[
            ...(modelValue === MIXED_VALUE
              ? [{ value: BULK_MIXED_OPTION, label: "(mixed)" }]
              : []),
            { value: INHERIT_DEFAULT_OPTION, label: defaultModelLabel },
            ...modelOptions,
          ]}
          {...modelHiding}
          nonHideableValues={[INHERIT_DEFAULT_OPTION, ""]}
          dropdownMaxHeight="300px"
          inline={true}
        />
      )}
    </FooterQuickPicker>
  );
};
