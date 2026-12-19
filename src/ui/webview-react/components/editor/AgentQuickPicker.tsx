import {
  INHERIT_DEFAULT_OPTION,
  NONE_OPTION,
  QUICK_PICKER_TARGETS,
  QUICK_PICKER_TARGET_KEYS,
} from "@root/types/DashboardConstants";
import React from "react";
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
import { useQuickPickerTarget } from "../../hooks/useQuickPickerTarget";
import { useWorkflowPropertyUpdater } from "../../hooks/useWorkflowPropertyUpdater";
import { useUiStore } from "../../store/uiStore";
import { DROPDOWN_NAMESPACES } from "../../types/dropdownNamespaces";
import { FOOTER_PICKERS } from "../../types/messages";
import {
  CustomSelect,
  getAgentDisplayName,
  toAgentSelectOption,
} from "../shared";
import { FooterQuickPicker } from "./FooterQuickPicker";
import { Icon } from "../shared/Icon";
import {
  AGENT_SELECTION_OPTIONS_META,
  WORKFLOW_AGENT_SELECTION_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";

interface AgentQuickPickerProps {
  isNarrow: boolean;
  showLabel: boolean;
  disabled?: boolean;
  disabledReason?: string;
}

export const AgentQuickPicker: React.FC<AgentQuickPickerProps> = ({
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
  const agentValue = multiSelection
    ? getBulkDisplayValue({ multiSelection, bulkPatch }, steps, "agent")
    : properties.agent;
  // The agent the workflow resolves to ("" for none), with an inline
  // sub-workflow's inherited layer and the settings default behind it.
  const resolvedAgent = useSettingsStore((s) => s.getEffectiveAgent());
  const hasWorkflowAgent = useSettingsStore(
    (s) => layeredWorkflowProperties(s).agent !== undefined
  );
  const availableAgents = useSettingsStore((s) => s.availableAgents);
  const footerOpenPicker = useUiStore((s) => s.footerOpenPicker);
  const setFooterOpenPicker = useUiStore((s) => s.setFooterOpenPicker);
  const hiddenDropdownOptions = useUiStore((s) => s.hiddenDropdownOptions);
  const hideDropdownOption = useUiStore((s) => s.hideDropdownOption);
  const unhideDropdownOption = useUiStore((s) => s.unhideDropdownOption);

  const { target, canChooseTarget, setTarget } = useQuickPickerTarget(
    QUICK_PICKER_TARGET_KEYS.AGENT
  );
  const { updateWorkflowProperty } = useWorkflowPropertyUpdater();
  const isWorkflowTarget = target === QUICK_PICKER_TARGETS.WORKFLOW;
  const isOpen = footerOpenPicker === FOOTER_PICKERS.AGENT;
  const close = () => setFooterOpenPicker(null);
  const resolvedAgentOption = availableAgents.find(
    (agent) => agent.path === resolvedAgent || agent.name === resolvedAgent
  );
  const resolvedAgentName = !resolvedAgent
    ? "None"
    : resolvedAgentOption
      ? getAgentDisplayName(resolvedAgentOption)
      : resolvedAgent;
  const defaultAgentLabel = `Inherit (${resolvedAgentName})`;

  const valueLabel =
    agentValue === MIXED_VALUE
      ? "(mixed)"
      : agentValue === undefined
        ? resolvedAgentName
        : agentValue === null
          ? "None"
          : (() => {
              const agent = availableAgents.find(
                (a) => a.path === agentValue || a.name === agentValue
              );
              return agent ? getAgentDisplayName(agent) : agentValue;
            })();

  const isOverride = agentValue !== undefined;
  const isWorkflowValue = !isOverride && hasWorkflowAgent && !!resolvedAgent;
  const hideableProps = {
    namespace: DROPDOWN_NAMESPACES.AGENT,
    hiddenValues: hiddenDropdownOptions[DROPDOWN_NAMESPACES.AGENT] ?? [],
    onHideOption: (v: string) =>
      hideDropdownOption(DROPDOWN_NAMESPACES.AGENT, v),
    onUnhideOption: (v: string) =>
      unhideDropdownOption(DROPDOWN_NAMESPACES.AGENT, v),
  };

  return (
    <FooterQuickPicker
      isNarrow={isNarrow}
      showLabel={showLabel && (isOverride || isWorkflowValue)}
      icon={
        <Icon
          name="agent"
          className={`codicon-sm transition-opacity ${isOverride ? "text-focus-border" : isWorkflowValue ? "" : "opacity-40"}`}
        />
      }
      valueLabel={valueLabel}
      isOverride={isOverride}
      isWorkflowValue={isWorkflowValue}
      isOpen={isOpen}
      onToggle={() => setFooterOpenPicker(isOpen ? null : "agent")}
      onClose={close}
      title={
        isWorkflowValue ? `Workflow agent: ${valueLabel}` : "Agent override"
      }
      heading="Agent"
      target={target}
      onTargetChange={canChooseTarget ? setTarget : undefined}
      popupMinWidth="260px"
      disabled={disabled}
      disabledReason={disabledReason}
    >
      {isWorkflowTarget ? (
        <CustomSelect
          key={target}
          schemaPath="agent"
          value={resolvedAgent || ""}
          onChange={(v) => {
            // "" is the workflow's explicit None, which clears a global default.
            updateWorkflowProperty("agent", v);
            close();
          }}
          options={[
            ...toSelectOptions(WORKFLOW_AGENT_SELECTION_OPTIONS_META, "agent"),
            ...availableAgents.map((agent) =>
              toAgentSelectOption(agent, agent.name || agent.path)
            ),
          ]}
          {...hideableProps}
          nonHideableValues={[""]}
          dropdownMaxHeight="300px"
          inline={true}
        />
      ) : (
        <CustomSelect
          key={target}
          schemaPath="agent"
          value={
            agentValue === MIXED_VALUE
              ? BULK_MIXED_OPTION
              : agentValue === undefined
                ? INHERIT_DEFAULT_OPTION
                : agentValue === null
                  ? NONE_OPTION
                  : agentValue
          }
          onChange={(v) => {
            if (v === BULK_MIXED_OPTION) {
              clearBulkPatchField("agent");
            } else if (v === INHERIT_DEFAULT_OPTION) {
              setProperty("agent", undefined);
            } else if (v === NONE_OPTION) {
              setProperty("agent", null);
            } else {
              setProperty("agent", v);
            }
            close();
          }}
          options={[
            ...(agentValue === MIXED_VALUE
              ? [{ value: BULK_MIXED_OPTION, label: "(mixed)" }]
              : []),
            ...toSelectOptions(AGENT_SELECTION_OPTIONS_META, "agent").map(
              (option) =>
                option.value === INHERIT_DEFAULT_OPTION
                  ? { ...option, label: defaultAgentLabel }
                  : option
            ),
            ...availableAgents.map((agent) =>
              toAgentSelectOption(agent, agent.name)
            ),
          ]}
          {...hideableProps}
          nonHideableValues={[INHERIT_DEFAULT_OPTION]}
          dropdownMaxHeight="300px"
          inline={true}
        />
      )}
    </FooterQuickPicker>
  );
};
