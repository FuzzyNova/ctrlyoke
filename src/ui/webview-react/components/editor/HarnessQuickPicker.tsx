import React, { useEffect, useRef } from "react";
import { useEditorStore } from "../../store/editorStore";
import {
  getBulkDisplayValue,
  MIXED_VALUE,
  BULK_MIXED_OPTION,
} from "../../store/editorStore";
import { useWorkflowStore } from "../../store/workflowStore";
import {
  layeredWorkflowProperties,
  useSettingsStore,
} from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { type HarnessId } from "../../types/messages";
import { FOOTER_PICKERS } from "../../types/messages";
import { DROPDOWN_NAMESPACES } from "../../types/dropdownNamespaces";
import { HarnessDropdown, HarnessIcon, HARNESS_DISPLAY_NAMES } from "../shared";
import { FooterQuickPicker } from "./FooterQuickPicker";
import { useHarnessUsageStore } from "@store/harnessUsageStore";
import {
  INHERIT_DEFAULT_OPTION,
  MESSAGE_TYPES,
  PICKER_SHORTCUT_TARGETS,
  QUICK_PICKER_TARGETS,
  QUICK_PICKER_TARGET_KEYS,
} from "@root/types/DashboardConstants";
import { sendMessage } from "@messaging/sendMessage";
import { buildHarnessChangeCascade } from "@utils/harnessChangeCascade";
import { useUsagePercentDirection } from "@hooks/useUsagePercentDirection";
import { useQuickPickerTarget } from "@hooks/useQuickPickerTarget";
import { useWorkflowPropertyUpdater } from "@hooks/useWorkflowPropertyUpdater";
import {
  formatHarnessUsageTooltip,
  getHarnessAvailabilityPhrase,
  getHarnessUsageDisplay,
} from "@utils/harnessUsageDisplay";

export const HARNESS_WORKFLOW_TARGET_HINT =
  "Changes the harness for this workflow. Choose Prompt to change only the next step.";

interface HarnessQuickPickerProps {
  isNarrow: boolean;
  showLabel: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

export const HarnessQuickPicker: React.FC<HarnessQuickPickerProps> = ({
  isNarrow,
  showLabel,
  disabled = false,
  disabledReason,
}) => {
  const properties = useEditorStore((s) => s.properties);
  const setHarnessCascade = useEditorStore((s) => s.setHarnessCascade);
  const clearBulkPatchField = useEditorStore((s) => s.clearBulkPatchField);
  const clearBulkCascadeCompanions = useEditorStore(
    (s) => s.clearBulkCascadeCompanions
  );
  const multiSelection = useEditorStore((s) => s.multiSelection);
  const bulkPatch = useEditorStore((s) => s.bulkPatch);
  const steps = useWorkflowStore((s) => s.steps);
  const harnessValue = multiSelection
    ? getBulkDisplayValue({ multiSelection, bulkPatch }, steps, "harness")
    : properties.harness;
  // The workflow's harness, with an inline sub-workflow's inherited layer and
  // the settings default behind it.
  const resolvedHarness = useSettingsStore((s) => s.getEffectiveHarness());
  const hasWorkflowHarness = useSettingsStore(
    (s) => layeredWorkflowProperties(s).harness !== undefined
  );
  const harnessStatus = useSettingsStore((s) => s.harnessStatus);
  const footerOpenPicker = useUiStore((s) => s.footerOpenPicker);
  const setFooterOpenPicker = useUiStore((s) => s.setFooterOpenPicker);
  const hiddenDropdownOptions = useUiStore((s) => s.hiddenDropdownOptions);
  const hideDropdownOption = useUiStore((s) => s.hideDropdownOption);
  const unhideDropdownOption = useUiStore((s) => s.unhideDropdownOption);
  const hintDismissed = useUiStore((s) => s.harnessWorkflowTargetHintDismissed);
  const dismissHint = useUiStore((s) => s.dismissHarnessWorkflowTargetHint);
  const { target, canChooseTarget, setTarget } = useQuickPickerTarget(
    QUICK_PICKER_TARGET_KEYS.HARNESS_MODEL
  );
  const { setWorkflowHarness } = useWorkflowPropertyUpdater();
  const isWorkflowTarget = target === QUICK_PICKER_TARGETS.WORKFLOW;

  const isOpen = footerOpenPicker === FOOTER_PICKERS.HARNESS;

  // Shown the first time the popup opens on the Workflow target, and dismissed
  // for good when that popup closes.
  const showHint = isOpen && isWorkflowTarget && !hintDismissed;
  const hintShownRef = useRef(false);
  useEffect(() => {
    if (showHint) hintShownRef.current = true;
    if (!isOpen && hintShownRef.current) {
      hintShownRef.current = false;
      dismissHint();
    }
  }, [dismissHint, isOpen, showHint]);

  const resolvedHarnessName =
    HARNESS_DISPLAY_NAMES[resolvedHarness] ?? resolvedHarness;
  const defaultHarnessLabel = `Inherit (${resolvedHarnessName})`;

  const valueLabel =
    harnessValue === MIXED_VALUE
      ? "(mixed)"
      : harnessValue
        ? (HARNESS_DISPLAY_NAMES[harnessValue as HarnessId] ?? harnessValue)
        : resolvedHarnessName;

  const close = () => setFooterOpenPicker(null);

  const handlePromptHarnessChange = (newHarness: string) => {
    if (newHarness === BULK_MIXED_OPTION) {
      clearBulkPatchField("harness");
      clearBulkCascadeCompanions();
    } else {
      setHarnessCascade(buildHarnessChangeCascade(newHarness));
    }
    close();
  };

  const handleWorkflowHarnessChange = (newHarness: string) => {
    setWorkflowHarness(newHarness);
    close();
  };

  const activeHarnessId = (properties.harness ?? resolvedHarness) as HarnessId;
  const isOverride = properties.harness !== undefined;
  const isWorkflowValue = !isOverride && hasWorkflowHarness;
  useEffect(() => {
    // Cache delivery is synchronous from the extension side; the provider
    // refresh is deliberately scheduled in the background and never gates a run.
    sendMessage(MESSAGE_TYPES.REQUEST_HARNESS_USAGE);
  }, [activeHarnessId]);
  const usageSnapshot = useHarnessUsageStore(
    (state) => state.snapshotsByHarness[activeHarnessId]
  );
  const percentDirection = useUsagePercentDirection();
  const usageDisplay = getHarnessUsageDisplay(usageSnapshot, percentDirection);
  const availabilityPhrase = getHarnessAvailabilityPhrase(
    harnessStatus[activeHarnessId]
  );

  const overrideLabel = isOverride
    ? `Harness override: ${valueLabel}`
    : isWorkflowValue
      ? `Workflow harness: ${valueLabel}`
      : `Harness: ${defaultHarnessLabel}`;
  const tooltip = formatHarnessUsageTooltip(
    usageDisplay,
    availabilityPhrase,
    overrideLabel
  );

  return (
    <FooterQuickPicker
      isNarrow={isNarrow}
      showLabel={showLabel}
      icon={
        <HarnessIcon
          harnessId={activeHarnessId}
          size={16}
          dimmed={!isOverride && !isWorkflowValue}
        />
      }
      valueLabel={valueLabel}
      badgeLabel={usageDisplay.percentOnly}
      isOverride={isOverride}
      isWorkflowValue={isWorkflowValue}
      isOpen={isOpen}
      onToggle={() => setFooterOpenPicker(isOpen ? null : "harness")}
      onClose={close}
      title={tooltip}
      heading="Harness"
      target={target}
      onTargetChange={canChooseTarget ? setTarget : undefined}
      notice={showHint ? HARNESS_WORKFLOW_TARGET_HINT : undefined}
      popupMinWidth="260px"
      disabled={disabled}
      disabledReason={disabledReason}
      shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_HARNESS}
    >
      <HarnessDropdown
        // Remount on a target flip so the list's own state (highlighted row,
        // shown-hidden toggle) starts fresh for the other scope.
        key={target}
        shortcutTarget={PICKER_SHORTCUT_TARGETS.STEP_HARNESS}
        onRequestClose={close}
        schemaPath="harness"
        value={
          isWorkflowTarget
            ? resolvedHarness
            : harnessValue === MIXED_VALUE
              ? BULK_MIXED_OPTION
              : (harnessValue ?? INHERIT_DEFAULT_OPTION)
        }
        onChange={
          isWorkflowTarget
            ? handleWorkflowHarnessChange
            : handlePromptHarnessChange
        }
        showDefault={!isWorkflowTarget}
        defaultLabel={defaultHarnessLabel}
        defaultHarnessId={resolvedHarness}
        showStatus={true}
        harnessStatus={harnessStatus}
        hiddenValues={hiddenDropdownOptions[DROPDOWN_NAMESPACES.HARNESS] ?? []}
        onHideOption={(v) => hideDropdownOption(DROPDOWN_NAMESPACES.HARNESS, v)}
        onUnhideOption={(v) =>
          unhideDropdownOption(DROPDOWN_NAMESPACES.HARNESS, v)
        }
        dropdownMaxHeight="300px"
        inline={true}
      />
    </FooterQuickPicker>
  );
};
