import React from "react";
import {
  useEditorStore,
  getBulkDisplayValue,
  MIXED_VALUE,
} from "../../store/editorStore";
import { useWorkflowStore } from "../../store/workflowStore";
import {
  layeredWorkflowProperties,
  useSettingsStore,
} from "../../store/settingsStore";
import { useQuickPickerTarget } from "../../hooks/useQuickPickerTarget";
import { useWorkflowPropertyUpdater } from "../../hooks/useWorkflowPropertyUpdater";
import {
  QUICK_PICKER_TARGETS,
  QUICK_PICKER_TARGET_KEYS,
} from "@root/types/DashboardConstants";
import { useUiStore } from "../../store/uiStore";
import { DROPDOWN_NAMESPACES } from "../../types/dropdownNamespaces";
import { FOOTER_PICKERS } from "../../types/messages";
import { SkillsSelect, toSkillSelectOption } from "../shared";
import { FooterQuickPicker } from "./FooterQuickPicker";
import { Icon } from "../shared/Icon";

interface SkillsQuickPickerProps {
  isNarrow: boolean;
  showLabel: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

export const SkillsQuickPicker: React.FC<SkillsQuickPickerProps> = ({
  isNarrow,
  showLabel,
  disabled = false,
  disabledReason,
}) => {
  const properties = useEditorStore((s) => s.properties);
  const setProperty = useEditorStore((s) => s.setProperty);
  const multiSelection = useEditorStore((s) => s.multiSelection);
  const bulkPatch = useEditorStore((s) => s.bulkPatch);
  const clearBulkPatchField = useEditorStore((s) => s.clearBulkPatchField);
  const steps = useWorkflowStore((s) => s.steps);
  // The workflow's skills, with an inline sub-workflow's inherited layer and
  // the settings default behind it.
  const layeredSkills = useSettingsStore(
    (s) => layeredWorkflowProperties(s).skills
  );
  const globalSkills = useSettingsStore((s) => s.globalSettings.skills);
  const availableSkills = useSettingsStore((s) => s.availableSkills);
  const footerOpenPicker = useUiStore((s) => s.footerOpenPicker);
  const setFooterOpenPicker = useUiStore((s) => s.setFooterOpenPicker);
  const hiddenDropdownOptions = useUiStore((s) => s.hiddenDropdownOptions);
  const hideDropdownOption = useUiStore((s) => s.hideDropdownOption);
  const unhideDropdownOption = useUiStore((s) => s.unhideDropdownOption);

  const { target, canChooseTarget, setTarget } = useQuickPickerTarget(
    QUICK_PICKER_TARGET_KEYS.SKILLS
  );
  const { updateWorkflowProperty } = useWorkflowPropertyUpdater();
  const isWorkflowTarget = target === QUICK_PICKER_TARGETS.WORKFLOW;
  const isOpen = footerOpenPicker === FOOTER_PICKERS.SKILLS;

  const resolvedSkills =
    layeredSkills === undefined ? (globalSkills ?? []) : (layeredSkills ?? []);
  const defaultSkillsLabel =
    resolvedSkills.length === 0
      ? "Inherit (None)"
      : resolvedSkills.length <= 2
        ? `Inherit (${resolvedSkills.join(", ")})`
        : `Inherit (${resolvedSkills.slice(0, 2).join(", ")} +${resolvedSkills.length - 2})`;

  const rawSkillsValue = multiSelection
    ? getBulkDisplayValue({ multiSelection, bulkPatch }, steps, "skills")
    : properties.skills;
  const isMixed = rawSkillsValue === MIXED_VALUE;
  const skillsValue = isMixed
    ? undefined
    : (rawSkillsValue as string[] | null | undefined);

  const resolvedSkillsLabel =
    resolvedSkills.length === 0
      ? "None"
      : resolvedSkills.length <= 2
        ? resolvedSkills.join(", ")
        : `${resolvedSkills.slice(0, 2).join(", ")} +${resolvedSkills.length - 2}`;

  let valueLabel: string;
  if (isMixed) {
    valueLabel = "(mixed)";
  } else if (skillsValue === undefined) {
    valueLabel = resolvedSkillsLabel;
  } else if (skillsValue === null) {
    valueLabel = "None";
  } else if (skillsValue.length === 0) {
    valueLabel = "None selected";
  } else if (skillsValue.length <= 2) {
    valueLabel = skillsValue.join(", ");
  } else {
    valueLabel = `${skillsValue.slice(0, 1).join(", ")} +${skillsValue.length - 1}`;
  }

  const isOverride = isMixed || skillsValue !== undefined;
  const isWorkflowValue =
    !isOverride && layeredSkills !== undefined && resolvedSkills.length > 0;

  return (
    <FooterQuickPicker
      isNarrow={isNarrow}
      showLabel={showLabel && (isOverride || isWorkflowValue)}
      icon={
        <Icon
          name="tools"
          className={`codicon-sm transition-opacity ${isOverride ? "text-focus-border" : isWorkflowValue ? "" : "opacity-40"}`}
        />
      }
      valueLabel={valueLabel}
      isOverride={isOverride}
      isWorkflowValue={isWorkflowValue}
      isOpen={isOpen}
      onToggle={() => setFooterOpenPicker(isOpen ? null : "skills")}
      onClose={() => setFooterOpenPicker(null)}
      title={
        isWorkflowValue ? `Workflow skills: ${valueLabel}` : "Skills override"
      }
      heading="Skills"
      target={target}
      onTargetChange={canChooseTarget ? setTarget : undefined}
      popupMinWidth="260px"
      popupMaxWidth="340px"
      disabled={disabled}
      disabledReason={disabledReason}
    >
      <SkillsSelect
        key={target}
        value={
          isWorkflowTarget
            ? resolvedSkills.length === 0
              ? null
              : resolvedSkills
            : skillsValue
        }
        // A workflow stores its explicit "None" as [], which clears a global
        // default; it has no Inherit row to return undefined from.
        onChange={(v) =>
          isWorkflowTarget
            ? updateWorkflowProperty("skills", v ?? [])
            : setProperty("skills", v)
        }
        showInherit={!isWorkflowTarget}
        availableSkills={availableSkills.map(toSkillSelectOption)}
        defaultLabel={defaultSkillsLabel}
        namespace={DROPDOWN_NAMESPACES.SKILLS}
        hiddenValues={hiddenDropdownOptions[DROPDOWN_NAMESPACES.SKILLS] ?? []}
        onHideOption={(v) => hideDropdownOption(DROPDOWN_NAMESPACES.SKILLS, v)}
        onUnhideOption={(v) =>
          unhideDropdownOption(DROPDOWN_NAMESPACES.SKILLS, v)
        }
        dropdownMaxHeight="300px"
        inline={true}
        mixed={isMixed}
        onSelectMixed={() => clearBulkPatchField("skills")}
      />
    </FooterQuickPicker>
  );
};
