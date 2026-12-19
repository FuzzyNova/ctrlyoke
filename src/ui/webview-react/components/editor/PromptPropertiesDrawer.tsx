import { useEditedLinkedStep } from "@hooks/useEditedLinkedStep";
import { useOpenWorkflowValue } from "@hooks/useOpenWorkflowValue";
import { StepDefinitionUses } from "./StepDefinitionUses";
import { buildEditorStep } from "@utils/editorStepBuilder";
import { useConditionPresetPicker } from "@hooks/useConditionPresetPicker";
import { WorkflowVariableValue } from "@components/shared/WorkflowVariableValue";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { ErrorBehavior } from "@root/types/CtrlYokeTypes";
import { getStepDraftContent } from "@utils/stepDraftContent";
import { useElementNarrow } from "../../hooks/useElementNarrow";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { Button } from "../shared/Button";
import { useCompatibilityDiagnostics } from "../../hooks/useCompatibilityDiagnostics";
import {
  useEditorStore,
  END_CONDITION_DEFAULTS,
  PROPERTY_DEFAULTS,
  type PropertyValues,
} from "../../store/editorStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useUiStore } from "../../store/uiStore";
import { useWorkflowStore } from "../../store/workflowStore";
import {
  CONDITION_ACTIONS,
  type HarnessId,
  type ToolPermissionsOverride,
  type ToolPermissionMode,
  type HeadlessApprovalPolicy,
  type PriorContext,
} from "../../types/messages";
import {
  INHERIT_DEFAULT_OPTION,
  NONE_OPTION,
  PROMPT_PROPERTIES,
  PRIOR_CONTEXT_DETAILS,
  RESUME_SESSION_SELECTIONS,
  EXECUTION_MODE_HELP_TEXT,
  PERMISSION_MODES,
  HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  HEADLESS_APPROVAL_POLICIES,
  SANDBOX_UI_LABELS,
  resolveSandboxRequest,
  sandboxModeApplies,
  REASONING_EFFORT_UI_LABELS,
  reasoningEffortSelectionFromValue,
  reasoningEffortValueFromSelection,
  sandboxModeSelectOptions,
  sandboxModeSelectionFromValue,
  sandboxModeValueFromSelection,
  sandboxSelectOptions,
  sandboxSelectionFromValue,
  sandboxValueFromSelection,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  ERROR_BEHAVIOR_ACTIONS,
  PROPERTY_EDITOR_MODES,
  STEP_COLOR_MODES,
  type ExecutionMode,
} from "../../../../types/DashboardConstants";
import {
  DROPDOWN_NAMESPACES,
  getResumeSessionOptions,
  resumeSessionSelection,
} from "../../types/dropdownNamespaces";
import { SESSION_ID_SENTINELS } from "../../types/messages";
import {
  CustomSelect,
  getAgentDisplayName,
  toAgentSelectOption,
  toSkillSelectOption,
  DrawerRow,
  PropertyGroup,
  PageTitle,
  HarnessDropdown,
  HARNESS_DISPLAY_NAMES,
  formatPriorContextLabel,
  PriorContextSelect,
  SkillsSelect,
  McpServersEditor,
  buildMcpDefaultLabel,
  type McpServersValue,
  FieldDiagnostic,
  CompatibilitySummary,
  buildPermissionsDefaultLabel,
  permissionModeAllowsAllowedTools,
  ErrorBehaviorEditor,
  SecretGrantsEditor,
  ScriptConditionEditor,
  AnimatedSection,
  AutoResumeStatusRow,
  ExitButton,
  HeaderResetAllButton,
  AdditionalArgsEditor,
} from "../shared";
import {
  ADDITIONAL_ARGS_SELECTION_OPTIONS_META,
  AGENT_SELECTION_OPTIONS_META,
  ERROR_BEHAVIOR_SELECTION_OPTIONS_META,
  ERROR_BEHAVIOR_ACTION_OPTIONS_META,
  EXECUTION_MODE_OPTIONS_META,
  PERMISSION_MODE_OPTIONS_META,
  HEADLESS_APPROVAL_POLICY_OPTIONS_META,
  PRIOR_CONTEXT_DETAIL_OPTIONS_META,
  RESUME_SESSION_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";
import { getAutoResumePreview } from "../../utils/autoResumePreview";
import {
  agentWarning,
  modelWarning,
  skillsWarning,
} from "@utils/dropdownValidation";
import { fieldValidationBorderClass } from "@utils/fieldValidation";
import { schemaFieldTitle } from "@utils/schemaPropertyLabels";
import {
  diagnosticsForPermissionField,
  diagnosticsForHookEvents,
  diagnosticsForMcpFiltering,
  diagnosticsForPermissions,
  firstCompatibilityProperty,
  formatCompatibilitySource,
  reasoningEffortDiagnostics,
  sandboxSupportDiagnostic,
  toFieldDiagnostic,
} from "@utils/compatibilityDiagnostics";
import { HooksEditor } from "../shared/HooksEditor";
import { StepColorField } from "./StepColorField";
import { EDITOR_FOOTER_HEIGHT } from "./EditorFooter";
import {
  DRAWER_PAGES,
  stepDrawerPageTitle,
  type DrawerPage,
} from "../../types/drawerPages";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { getExecutionPreviewEditorSnapshot } from "@utils/executionPreview";
import { parseSecretReferences } from "@root/utils/SecretReferenceParser";
import { reasoningEffortPickerOptions } from "@utils/reasoningEffortPicker";
import { Icon } from "../shared/Icon";
import {
  getBulkDisplayValue,
  MIXED_VALUE,
  BULK_MIXED_OPTION,
} from "../../store/editorStore";
import {
  BULK_EDITABLE_PROMPT_STEP_KEYS,
  CONDITION_USE_SITES,
  EDITOR_TARGET_KINDS,
} from "@root/types/DashboardConstants";
import {
  CONDITION_SOURCE_KINDS,
  conditionSourceOf,
  isConditionReference,
  type ConditionSource,
} from "@utils/conditionPresetUi";
import { ConditionSourceSelect } from "../shared/ConditionSourceSelect";
import { PresetReferenceSummary } from "../shared/PresetReferenceSummary";
import { useBulkSelectionGates } from "../../hooks/useBulkSelectionGates";
import {
  useEditorConditionCatalog,
  useEditorResolvableConditions,
} from "../../hooks/useEditorConditionCatalog";
import { useModelDropdownHiding } from "../../hooks/useModelDropdownHiding";
import { modelSummaryLabel } from "../../utils/modelLabels";

/** Drawer fields whose own controls render a "(mixed)" state; others show inherit. */
const MIXED_AWARE_DRAWER_KEYS: ReadonlySet<string> = new Set([
  PROMPT_PROPERTIES.HARNESS,
  PROMPT_PROPERTIES.MODEL,
  PROMPT_PROPERTIES.AGENT,
  PROMPT_PROPERTIES.ADDITIONAL_ARGS,
  PROMPT_PROPERTIES.END_CONDITION,
  PROMPT_PROPERTIES.PRE_CONDITION,
]);
import { buildHarnessChangeCascade } from "../../utils/harnessChangeCascade";
import { harnessScopedFallbackLabel } from "../../utils/harnessScopedFallback";
import { inheritsWorkflowHarnessScopedValues } from "@root/types/ExecutionPropertyResolver";

interface PromptPropertiesDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  activePage: DrawerPage;
  onRequestPage?: (page: DrawerPage, focusId: string) => void;
  hasPreCondition?: boolean;
}

/**
 * PromptPropertiesDrawer - Slide-up panel for prompt properties
 *
 * Layout (two-column grid throughout, matching WorkflowPropertiesPanel ordering):
 * - Harness + Model, then Execution Mode, Agent + Skills, and Additional Args
 * - Step Color follows Additional Args when enabled
 * - Row 4: Allow Dynamic Extension + Resume Session (with paired Session ID)
 * - End Condition section (full width)
 */
export const PromptPropertiesDrawer: React.FC<PromptPropertiesDrawerProps> = ({
  isOpen,
  onClose,
  activePage,
  onRequestPage,
  hasPreCondition = false,
}) => {
  const {
    properties,
    setProperty,
    setHarnessCascade,
    clearBulkPatchField,
    clearBulkCascadeCompanions,
    multiSelection,
    bulkPatch,
    setEndCondition,
    clearEndCondition,
    selectedPromptIndex,
    selectionTarget,
  } = useEditorStore();

  const {
    availableAgents,
    availableSkills,
    globalSettings,
    workflowProperties,
    getModelsForHarness,
    getEffectiveModel,
    getEffectiveAdditionalArgs,
    getEffectiveReasoningEffort,
  } = useSettingsStore();
  const steps = useWorkflowStore((s) => s.steps);
  const bulkGates = useBulkSelectionGates();
  const selectionCapabilities = bulkGates.capabilities;
  const bulkEditable = new Set<string>(BULK_EDITABLE_PROMPT_STEP_KEYS);
  const bulkEditDisabledReason = bulkGates.promptPropertyDisabledReason;
  const editedLinkedStep = useEditedLinkedStep();
  // A linked step's preset content is read-only: every property is part of it.
  const linkedContentLocked = editedLinkedStep?.contentLocked === true;
  const fieldDisabled = (key: keyof typeof properties) =>
    linkedContentLocked ||
    Boolean(
      multiSelection &&
      (!bulkEditable.has(key) ||
        !selectionCapabilities?.canEditPromptProperties)
    );
  const displayedProperties = multiSelection
    ? (Object.fromEntries(
        Object.keys(properties).map((key) => {
          const value = getBulkDisplayValue(
            { multiSelection, bulkPatch },
            steps,
            key as keyof typeof properties
          );
          return [
            key,
            value === MIXED_VALUE && !MIXED_AWARE_DRAWER_KEYS.has(key)
              ? undefined
              : value,
          ];
        })
      ) as unknown as typeof properties)
    : properties;
  const harnessScopedTooltip = bulkGates.harnessScopedDisabledReason;
  const harnessScopedOptionsDisabled = harnessScopedTooltip !== undefined;
  const hasEditorContent = useEditorStore(
    (s) => getStepDraftContent(s).trim().length > 0
  );
  const promptText = useEditorStore((s) => s.promptText);
  // What the Definitions page reads: a linked step's saved step (its marker
  // belongs to the saved step), otherwise the step as the editor shows it.
  const editorState = useEditorStore();
  const showsDefinitionUses =
    activePage === DRAWER_PAGES.DEFINITIONS && !multiSelection;
  const definitionUsesStep = useMemo(
    () =>
      showsDefinitionUses
        ? (editedLinkedStep?.step ??
          (buildEditorStep(editorState, undefined) as unknown as Record<
            string,
            unknown
          >))
        : undefined,
    [showsDefinitionUses, editedLinkedStep, editorState]
  );
  const { hiddenDropdownOptions, hideDropdownOption, unhideDropdownOption } =
    useUiStore();
  const isMobile = useIsMobile();
  // The drawer is not a popup, so the pencil has nothing to close first.
  const harnessValueAction = useOpenWorkflowValue(DRAWER_PAGES.HARNESS);
  const permissionsValueAction = useOpenWorkflowValue(DRAWER_PAGES.PERMISSIONS);
  // Driven by PROPERTY_DEFAULTS, which lists every PropertyValues key, so a
  // new drawer property is reset without touching this handler.
  const handleResetAllToInherit = useCallback(() => {
    for (const key of Object.keys(
      PROPERTY_DEFAULTS
    ) as (keyof PropertyValues)[]) {
      if (key === PROMPT_PROPERTIES.END_CONDITION) continue;
      setProperty(key, PROPERTY_DEFAULTS[key]);
    }
    clearEndCondition();
  }, [setProperty, clearEndCondition]);

  const [drawerRef, isNarrow] = useElementNarrow<HTMLDivElement>(576);

  // ── Resolved "Default (X)" labels ────────────────────────────────────────
  // Each label shows what value the prompt will actually use when set to Default,
  // resolving through the three-tier chain: prompt → workflow → global settings.

  const editorConditionCatalog = useEditorConditionCatalog();
  const resolvableConditions = useEditorResolvableConditions();
  const resolvedHarness = (workflowProperties.harness ??
    globalSettings.harness) as HarnessId;
  const defaultHarnessLabel = `Inherit (${HARNESS_DISPLAY_NAMES[resolvedHarness] ?? resolvedHarness})`;

  // The harness this step runs on. Model, Reasoning Effort and Additional Args fall back to the
  // workflow's values only on the workflow's own harness (see
  // inheritsWorkflowHarnessScopedValues); `null` marks a bulk selection whose
  // steps run on different harnesses.
  const isHarnessMixed =
    (displayedProperties.harness as unknown) === MIXED_VALUE;
  const currentHarness = (
    isHarnessMixed
      ? resolvedHarness
      : (displayedProperties.harness ?? resolvedHarness)
  ) as HarnessId;
  const fallbackHarness = isHarnessMixed ? null : currentHarness;
  const inheritsWorkflowHarnessScoped = inheritsWorkflowHarnessScopedValues(
    currentHarness,
    resolvedHarness
  );

  const models = getModelsForHarness(currentHarness);
  const modelHiding = useModelDropdownHiding(currentHarness, models);
  const resolvedModelValue = getEffectiveModel(currentHarness);
  const resolvedModelLabel = modelSummaryLabel(resolvedModelValue, models);
  const defaultModelLabel = harnessScopedFallbackLabel(
    fallbackHarness,
    resolvedHarness,
    resolvedModelLabel || "None"
  );

  const resolvedAgent =
    workflowProperties.agent === undefined
      ? globalSettings.agent
      : workflowProperties.agent;
  const resolvedAgentName = !resolvedAgent
    ? "None"
    : (() => {
        const agent = availableAgents.find(
          (a) => a.path === resolvedAgent || a.name === resolvedAgent
        );
        return agent ? getAgentDisplayName(agent) : resolvedAgent;
      })();
  const defaultAgentLabel = `Inherit (${resolvedAgentName})`;

  const resolvedSkills =
    workflowProperties.skills === undefined
      ? (globalSettings.skills ?? [])
      : (workflowProperties.skills ?? []);
  const defaultSkillsLabel =
    resolvedSkills.length === 0 ? "Inherit (None)" : "Inherit (Custom)";

  const resolvedSecrets =
    workflowProperties.secrets !== undefined
      ? (workflowProperties.secrets ?? [])
      : (globalSettings.secrets ?? []);
  const inlineSecretNames = useMemo(
    () => [
      ...new Set(
        parseSecretReferences(promptText).map((reference) => reference.name)
      ),
    ],
    [promptText]
  );
  const resolvedAdditionalArgs = getEffectiveAdditionalArgs(currentHarness);
  const defaultAdditionalArgsLabel = harnessScopedFallbackLabel(
    fallbackHarness,
    resolvedHarness,
    resolvedAdditionalArgs ? "Custom" : "None"
  );

  const resolvedExecutionMode =
    workflowProperties.executionMode ?? globalSettings.executionMode;
  const defaultExecutionModeLabel = `Inherit (${
    Object.values(EXECUTION_MODE_OPTIONS_META).find(
      (option) => option.value === resolvedExecutionMode
    )?.label ?? resolvedExecutionMode
  })`;

  const resolvedResumeSession =
    workflowProperties.resumeSession ?? globalSettings.resumeSession;
  const resolvedSessionId = workflowProperties.sessionId;

  // Whether a blank Session ID field currently means "auto-resume the most
  // recent session with the same harness", accounting for prompt-level
  // overrides falling back to the resolved workflow/global values.
  const effectiveResumeSessionForHint =
    displayedProperties.resumeSession ?? resolvedResumeSession;
  const effectiveSessionIdForHint =
    displayedProperties.sessionId !== undefined
      ? displayedProperties.sessionId
      : resolvedSessionId;
  const showAutoResumeHint =
    effectiveResumeSessionForHint === true &&
    effectiveSessionIdForHint !== SESSION_ID_SENTINELS.FINAL_STEP &&
    !effectiveSessionIdForHint;

  const defaultResumeSessionLabel =
    resolvedResumeSession &&
    resolvedSessionId === SESSION_ID_SENTINELS.FINAL_STEP
      ? `Inherit (${RESUME_SESSION_OPTIONS_META[SESSION_ID_SENTINELS.FINAL_STEP].label})`
      : `Inherit (${RESUME_SESSION_OPTIONS_META[resolvedResumeSession ? RESUME_SESSION_SELECTIONS.YES : RESUME_SESSION_SELECTIONS.NO].label})`;

  // Session ID display in prompt-level drawer
  const isSessionIdDefault = displayedProperties.resumeSession === undefined;
  const isSessionIdActive =
    displayedProperties.resumeSession === true &&
    displayedProperties.sessionId !== SESSION_ID_SENTINELS.FINAL_STEP;
  const sessionIdDisplayValue = isSessionIdActive
    ? (displayedProperties.sessionId ?? "")
    : isSessionIdDefault &&
        resolvedResumeSession &&
        resolvedSessionId !== SESSION_ID_SENTINELS.FINAL_STEP
      ? (resolvedSessionId ?? "")
      : "";
  const sessionIdTooltip = isSessionIdActive
    ? undefined
    : isSessionIdDefault
      ? "Using workflow-level Resume Session setting. Select Yes to override."
      : displayedProperties.resumeSession === true &&
          displayedProperties.sessionId === SESSION_ID_SENTINELS.FINAL_STEP
        ? "Using Final Step Session — no explicit Session ID needed"
        : "Set Resume Session to Yes to specify a Session ID";

  // Additional Args display mode
  const additionalArgsMode =
    (displayedProperties.additionalArgs as unknown) === MIXED_VALUE
      ? BULK_MIXED_OPTION
      : displayedProperties.additionalArgs === undefined
        ? INHERIT_DEFAULT_OPTION
        : displayedProperties.additionalArgs === null
          ? NONE_OPTION
          : PROPERTY_EDITOR_MODES.CUSTOM;
  const isAdditionalArgsActive =
    additionalArgsMode === PROPERTY_EDITOR_MODES.CUSTOM;
  const additionalArgsDisabled =
    fieldDisabled(PROMPT_PROPERTIES.ADDITIONAL_ARGS) ||
    harnessScopedOptionsDisabled;
  const additionalArgsDisplayValue = isAdditionalArgsActive
    ? typeof displayedProperties.additionalArgs === "string"
      ? displayedProperties.additionalArgs
      : ""
    : additionalArgsMode === INHERIT_DEFAULT_OPTION
      ? (resolvedAdditionalArgs ?? "")
      : "";
  const additionalArgsTooltip = isAdditionalArgsActive
    ? undefined
    : additionalArgsMode === INHERIT_DEFAULT_OPTION
      ? inheritsWorkflowHarnessScoped || isHarnessMixed
        ? "Inheriting from workflow settings. Select Custom to override."
        : `Using the settings default for ${HARNESS_DISPLAY_NAMES[currentHarness] ?? currentHarness}. Select Custom to override.`
      : "Set to None — no additional args will be passed";

  const resolvedMcpServers =
    workflowProperties.mcpServers !== undefined
      ? workflowProperties.mcpServers
      : globalSettings.mcpServers;
  const defaultMcpServersLabel = buildMcpDefaultLabel(
    resolvedMcpServers as McpServersValue
  );

  // ── Permissions page derived values ──────────────────────────────────────
  const defaultPermissionsLabel = buildPermissionsDefaultLabel(
    workflowProperties.toolPermissions,
    globalSettings.toolPermissions as ToolPermissionsOverride
  );
  const inheritedHeadlessApprovalPolicy =
    workflowProperties.toolPermissions?.headlessApprovals ??
    globalSettings.toolPermissions.headlessApprovals ??
    HEADLESS_APPROVAL_POLICIES.DENY;
  const inheritedHeadlessApprovalTimeoutSec =
    workflowProperties.toolPermissions?.headlessApprovalTimeoutSec ??
    globalSettings.toolPermissions.headlessApprovalTimeoutSec ??
    HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC;
  const displayedHeadlessApprovalTimeoutSec =
    displayedProperties.toolPermissions?.headlessApprovalTimeoutSec ??
    inheritedHeadlessApprovalTimeoutSec;
  const [headlessApprovalTimeoutDraft, setHeadlessApprovalTimeoutDraft] =
    useState(String(displayedHeadlessApprovalTimeoutSec));
  useEffect(() => {
    setHeadlessApprovalTimeoutDraft(
      String(displayedHeadlessApprovalTimeoutSec)
    );
  }, [displayedHeadlessApprovalTimeoutSec]);
  const compatibility = useCompatibilityDiagnostics({
    promptProperties: properties,
    promptTarget: selectionTarget,
  });
  const permissionDiagnostics = diagnosticsForPermissions(
    compatibility.diagnostics
  );
  const hookDiagnostics = diagnosticsForHookEvents(compatibility.diagnostics);
  const mcpDiagnostics = diagnosticsForMcpFiltering(compatibility.diagnostics);
  const sandboxSupport = sandboxSupportDiagnostic(compatibility.diagnostics);
  const reasoningEffortNotes = reasoningEffortDiagnostics(
    compatibility.diagnostics
  );
  const inheritedSandbox = resolveSandboxRequest(
    workflowProperties.sandbox,
    globalSettings.sandbox
  );
  // A bulk selection whose steps disagree keeps the mode visible: some may be On.
  const sandboxMixed =
    multiSelection !== null &&
    getBulkDisplayValue(
      { multiSelection, bulkPatch },
      steps,
      PROMPT_PROPERTIES.SANDBOX
    ) === MIXED_VALUE;
  const sandboxModeVisible =
    sandboxMixed ||
    sandboxModeApplies(
      resolveSandboxRequest(displayedProperties.sandbox, inheritedSandbox)
    );
  const allowedDiagnostics = diagnosticsForPermissionField(
    permissionDiagnostics,
    "allowedTools"
  );
  const deniedDiagnostics = diagnosticsForPermissionField(
    permissionDiagnostics,
    "deniedTools"
  );
  const modeDiagnostics = diagnosticsForPermissionField(
    permissionDiagnostics,
    "mode"
  );
  const reviewCompatibility = () => {
    const focusId = firstCompatibilityProperty(permissionDiagnostics, "prop");
    onRequestPage?.(DRAWER_PAGES.PERMISSIONS, focusId);
  };

  // A preset is not a step of this workflow, so there is nothing to preview.
  const isPresetTarget = selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET;
  const openDryRunStep = () => {
    if (isPresetTarget) return;
    if (selectedPromptIndex === null && !hasEditorContent) return;
    const stepIndex = selectedPromptIndex ?? steps.length;
    useExecutionPreviewStore
      .getState()
      .open({ kind: "step", stepIndex }, getExecutionPreviewEditorSnapshot());
  };
  // Resolved permission mode (prompt → workflow fallback) used for tab icon styling
  const resolvedPermMode =
    displayedProperties.toolPermissions === undefined
      ? workflowProperties.toolPermissions === null
        ? PERMISSION_MODES.NONE
        : (workflowProperties.toolPermissions?.mode ??
          PERMISSION_MODES.ALLOW_ALL)
      : displayedProperties.toolPermissions === null
        ? PERMISSION_MODES.NONE
        : (displayedProperties.toolPermissions.mode ??
          PERMISSION_MODES.ALLOW_ALL);

  const buildHeadlessApprovalPermissionOverride =
    (): ToolPermissionsOverride => {
      const current =
        displayedProperties.toolPermissions &&
        typeof displayedProperties.toolPermissions === "object"
          ? displayedProperties.toolPermissions
          : {};
      return {
        ...current,
        mode: current.mode ?? resolvedPermMode,
        allowedTools:
          current.allowedTools ??
          workflowProperties.toolPermissions?.allowedTools ??
          globalSettings.toolPermissions.allowedTools ??
          [],
        deniedTools:
          current.deniedTools ??
          workflowProperties.toolPermissions?.deniedTools ??
          globalSettings.toolPermissions.deniedTools ??
          [],
      };
    };
  const clearHeadlessApprovalPermissionField = (
    field: "headlessApprovals" | "headlessApprovalTimeoutSec"
  ) => {
    const current = displayedProperties.toolPermissions;
    if (!current || typeof current !== "object") return;
    const next = { ...current };
    delete next[field];
    setProperty(
      PROMPT_PROPERTIES.TOOL_PERMISSIONS,
      Object.keys(next).length > 0 ? next : undefined
    );
  };

  // ── Hooks page derived values ───────────────────────────────────────────
  const resolvedHooks = useMemo(() => {
    const effective =
      workflowProperties.hooks !== undefined
        ? workflowProperties.hooks
        : globalSettings.hooks;
    return Array.isArray(effective) ? effective : [];
  }, [workflowProperties.hooks, globalSettings.hooks]);

  const resolvedPriorContext =
    workflowProperties.priorContext ??
    (globalSettings.priorContext as PriorContext);
  const defaultPriorContextLabel = `Inherit (${formatPriorContextLabel(
    resolvedPriorContext
  )})`;
  const defaultPriorContextDetailLabel = `Inherit (${
    PRIOR_CONTEXT_DETAIL_OPTIONS_META[
      workflowProperties.priorContextDetail ?? PRIOR_CONTEXT_DETAILS.FULL
    ].label
  })`;

  const modelWarn =
    (displayedProperties.model as unknown) === MIXED_VALUE
      ? null
      : modelWarning(displayedProperties.model, currentHarness, models);
  const agentWarn =
    (displayedProperties.agent as unknown) === MIXED_VALUE
      ? null
      : agentWarning(displayedProperties.agent, availableAgents);
  const skillsWarn =
    (displayedProperties.skills as unknown) === MIXED_VALUE
      ? null
      : skillsWarning(displayedProperties.skills, availableSkills);

  // Preview of what auto-resume would do for this prompt, shown when the
  // Session ID field is blank (see showAutoResumeHint above).
  const autoResumeBeforeIndex = selectedPromptIndex ?? steps.length;
  const autoResumePreview = getAutoResumePreview(
    steps,
    autoResumeBeforeIndex,
    currentHarness
  );

  // Handle harness change - also clear the step's model, effort and additionalArgs overrides
  const handleHarnessChange = (newHarness: string) => {
    if (newHarness === BULK_MIXED_OPTION) {
      clearBulkPatchField(PROMPT_PROPERTIES.HARNESS);
      clearBulkCascadeCompanions();
    } else {
      setHarnessCascade(buildHarnessChangeCascade(newHarness));
    }
  };

  // ── Condition mode derivations ──────────────────────────────────────────────
  const conditionSourceFor = (value: unknown): ConditionSource =>
    (value as unknown) === MIXED_VALUE
      ? { kind: CONDITION_SOURCE_KINDS.MIXED }
      : conditionSourceOf(value);
  const endConditionSource = conditionSourceFor(
    displayedProperties.endCondition
  );
  const preConditionSource = conditionSourceFor(
    displayedProperties.preCondition
  );
  const conditionPresets = editorConditionCatalog;
  const conditionPicker = useConditionPresetPicker();
  const endConditionValue = displayedProperties.endCondition;
  const preConditionValue = displayedProperties.preCondition;
  // A preset is written as a reference, never a copy (so a later change to the
  // preset reaches the step). Custom is single-step: a bulk selection has no
  // condition form to merge, so only the other sources apply to it.
  const changeConditionSource =
    (
      key:
        | typeof PROMPT_PROPERTIES.END_CONDITION
        | typeof PROMPT_PROPERTIES.PRE_CONDITION,
      newCustom: () => PropertyValues["endCondition" | "preCondition"]
    ) =>
    (source: ConditionSource) => {
      switch (source.kind) {
        case CONDITION_SOURCE_KINDS.INHERIT:
          setProperty(key, undefined);
          break;
        case CONDITION_SOURCE_KINDS.NONE:
          setProperty(key, null);
          break;
        case CONDITION_SOURCE_KINDS.PRESET:
          setProperty(key, { use: source.name });
          break;
        case CONDITION_SOURCE_KINDS.CUSTOM:
          setProperty(key, newCustom());
          break;
        case CONDITION_SOURCE_KINDS.MIXED:
          break;
      }
    };
  const changePreConditionSource = changeConditionSource(
    PROMPT_PROPERTIES.PRE_CONDITION,
    () => ({ script: "", onFail: CONDITION_ACTIONS.SKIP_PROMPT })
  );
  const changeEndConditionSource = changeConditionSource(
    PROMPT_PROPERTIES.END_CONDITION,
    () => ({ ...END_CONDITION_DEFAULTS })
  );

  const errorBehaviorMode =
    displayedProperties.errorBehavior === undefined
      ? PROPERTY_EDITOR_MODES.INHERIT
      : PROPERTY_EDITOR_MODES.CUSTOM;

  const resolvedEndConditionForInherit =
    workflowProperties.endCondition !== undefined
      ? workflowProperties.endCondition
      : globalSettings.defaultEndCondition;

  const resolvedPreConditionForInherit =
    workflowProperties.preCondition !== undefined
      ? workflowProperties.preCondition
      : globalSettings.defaultPreCondition;

  const resolvedErrorBehaviorForInherit =
    workflowProperties.errorBehavior !== undefined
      ? workflowProperties.errorBehavior
      : globalSettings.defaultErrorBehavior;

  const buildConditionInheritLabel = (
    resolved:
      | typeof resolvedEndConditionForInherit
      | typeof resolvedPreConditionForInherit
  ): string => {
    if (resolved && "use" in resolved) return `Inherit (${resolved.use})`;
    return `Inherit (${resolved?.script ? "Custom" : "None"})`;
  };

  const endConditionInheritLabel = buildConditionInheritLabel(
    resolvedEndConditionForInherit
  );
  const preConditionInheritLabel = buildConditionInheritLabel(
    resolvedPreConditionForInherit
  );

  const buildErrorBehaviorInheritLabel = (
    resolved: ErrorBehavior | null | undefined
  ) => {
    const action = resolved?.onError;
    const label =
      (action && ERROR_BEHAVIOR_ACTION_OPTIONS_META[action]?.label) ??
      ERROR_BEHAVIOR_ACTION_OPTIONS_META[ERROR_BEHAVIOR_ACTIONS.STOP_WORKFLOW]
        .label;
    return `Inherit (${label})`;
  };

  const errorBehaviorInheritLabel = buildErrorBehaviorInheritLabel(
    resolvedErrorBehaviorForInherit
  );

  const errorBehaviorOptions = toSelectOptions(
    ERROR_BEHAVIOR_SELECTION_OPTIONS_META,
    "errorBehavior"
  ).map((option) =>
    option.value === PROPERTY_EDITOR_MODES.INHERIT
      ? { ...option, label: errorBehaviorInheritLabel }
      : option
  );

  return (
    <div
      ref={drawerRef}
      /* duration-300: App.tsx grows the editor panel over the same duration
         and easing (DRAWER_EXPANSION_ANIMATION_MS / _EASING) so the panel
         moves with this slide rather than snapping ahead of it. */
      className={`prompt-properties-drawer cy-touch-text absolute bottom-0 left-0 right-0 bg-sidebar-bg border-t-2 border-panel-border shadow-lg transition-transform duration-300 z-panel h-full flex flex-col overflow-hidden ${
        isOpen ? "translate-y-0" : ""
      }`}
      role="region"
      aria-labelledby="prompt-properties-heading"
      style={{
        transform: isOpen
          ? "translateY(0)"
          : `translateY(calc(100% + ${EDITOR_FOOTER_HEIGHT} + 2px))`,
      }}
      {...(!isOpen && { inert: true })}
    >
      {/* Header */}
      <div className="drawer-header shrink-0 flex items-center justify-between px-4 py-0 border-b border-panel-border bg-sidebar-drop-bg">
        <h3
          id="prompt-properties-heading"
          className="flex min-w-0 flex-1 items-center gap-1 text-xs font-semibold uppercase leading-none text-foreground"
        >
          <Icon name="settings" className="text-xs leading-none" />
          <span>Prompt Properties</span>
        </h3>
        <HeaderResetAllButton
          label="Reset all to inherit"
          onClick={handleResetAllToInherit}
        />
        <ExitButton
          className="ml-2"
          onClick={onClose}
          title="Close properties drawer"
          aria-label="Close properties drawer"
        />
      </div>

      {/* Body - Scrollable */}
      <div
        className={`drawer-body flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 py-2${activePage === DRAWER_PAGES.PERMISSIONS ? " flex flex-col" : ""}`}
      >
        <PageTitle
          title={stepDrawerPageTitle(activePage)}
          level={4}
          actions={
            activePage === DRAWER_PAGES.VALIDATION && (
              <button
                type="button"
                className="flex h-6 w-6 items-center justify-center rounded-sm text-description-fg transition-colors hover:bg-toolbar-hover-bg hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                onClick={openDryRunStep}
                disabled={!hasEditorContent || isPresetTarget}
                title={
                  isPresetTarget
                    ? "Not available while editing a preset"
                    : "Dry Run Step"
                }
                aria-label="Dry Run Step"
              >
                <Icon name="telescope" />
              </button>
            )
          }
        />
        {/* Page: Harness */}
        {activePage === DRAWER_PAGES.HARNESS && (
          <div className="space-y-2">
            {/* Harness + Model */}
            <DrawerRow narrow={isNarrow}>
              {/* Harness */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-harness"
                  title={schemaFieldTitle("Harness", "harness")}
                  className="text-xs font-semibold uppercase text-description-fg cursor-help"
                >
                  Harness
                </label>
                <WorkflowVariableValue
                  value={displayedProperties.harness}
                  label="Harness"
                  onClear={() => handleHarnessChange(INHERIT_DEFAULT_OPTION)}
                >
                  <HarnessDropdown
                    {...harnessValueAction}
                    id="prop-harness"
                    schemaPath="harness"
                    triggerAriaLabel="Harness"
                    value={
                      (displayedProperties.harness as unknown) === MIXED_VALUE
                        ? BULK_MIXED_OPTION
                        : (displayedProperties.harness ??
                          INHERIT_DEFAULT_OPTION)
                    }
                    onChange={handleHarnessChange}
                    disabled={Boolean(
                      multiSelection &&
                      !selectionCapabilities?.canEditPromptProperties
                    )}
                    triggerTitle={bulkEditDisabledReason}
                    showDefault={true}
                    defaultLabel={defaultHarnessLabel}
                    defaultHarnessId={resolvedHarness}
                    showStatus={false}
                    hiddenValues={
                      hiddenDropdownOptions[DROPDOWN_NAMESPACES.HARNESS] ?? []
                    }
                    onHideOption={(v) =>
                      hideDropdownOption(DROPDOWN_NAMESPACES.HARNESS, v)
                    }
                    onUnhideOption={(v) =>
                      unhideDropdownOption(DROPDOWN_NAMESPACES.HARNESS, v)
                    }
                  />
                </WorkflowVariableValue>
                <CompatibilitySummary
                  diagnostics={permissionDiagnostics}
                  onReview={reviewCompatibility}
                />
              </div>

              {/* Model */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-model"
                  title={schemaFieldTitle("Model", "model")}
                  className="text-xs font-semibold uppercase text-description-fg cursor-help"
                >
                  Model
                </label>
                <CustomSelect
                  {...harnessValueAction}
                  id="prop-model"
                  schemaPath="model"
                  triggerAriaLabel="Model"
                  value={
                    (displayedProperties.model as unknown) === MIXED_VALUE
                      ? BULK_MIXED_OPTION
                      : (displayedProperties.model ?? INHERIT_DEFAULT_OPTION)
                  }
                  onChange={(v) => {
                    if (v === BULK_MIXED_OPTION)
                      clearBulkPatchField(PROMPT_PROPERTIES.MODEL);
                    else
                      setProperty(
                        PROMPT_PROPERTIES.MODEL,
                        v === INHERIT_DEFAULT_OPTION ? undefined : v
                      );
                  }}
                  options={[
                    ...((displayedProperties.model as unknown) === MIXED_VALUE
                      ? [{ value: BULK_MIXED_OPTION, label: "(mixed)" }]
                      : []),
                    {
                      value: INHERIT_DEFAULT_OPTION,
                      label: defaultModelLabel,
                      pseudo: { omit: true },
                    },
                    ...(models.length === 0
                      ? [
                          {
                            value: "",
                            label: "Loading models...",
                            disabled: true,
                          },
                        ]
                      : models.map((m) => ({
                          value: m.value,
                          label: m.label,
                          description: m.description,
                        }))),
                  ]}
                  {...modelHiding}
                  nonHideableValues={[INHERIT_DEFAULT_OPTION, ""]}
                  warning={modelWarn ?? undefined}
                  disabled={
                    fieldDisabled(PROMPT_PROPERTIES.MODEL) ||
                    harnessScopedOptionsDisabled
                  }
                  triggerTitle={harnessScopedTooltip ?? bulkEditDisabledReason}
                />
              </div>
            </DrawerRow>

            {/* Reasoning Effort + Execution Mode */}
            <DrawerRow narrow={isNarrow}>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-reasoning-effort"
                  title={schemaFieldTitle(
                    REASONING_EFFORT_UI_LABELS.FIELD,
                    "reasoningEffort"
                  )}
                  className="text-xs font-semibold uppercase text-description-fg cursor-help"
                >
                  {REASONING_EFFORT_UI_LABELS.FIELD}
                </label>
                <CustomSelect
                  id="prop-reasoning-effort"
                  schemaPath="reasoningEffort"
                  triggerAriaLabel={REASONING_EFFORT_UI_LABELS.FIELD}
                  value={reasoningEffortSelectionFromValue(
                    displayedProperties.reasoningEffort
                  )}
                  onChange={(v) =>
                    setProperty(
                      PROMPT_PROPERTIES.REASONING_EFFORT,
                      reasoningEffortValueFromSelection(v)
                    )
                  }
                  options={reasoningEffortPickerOptions({
                    harness: currentHarness,
                    model:
                      typeof displayedProperties.model === "string" &&
                      (displayedProperties.model as unknown) !== MIXED_VALUE
                        ? displayedProperties.model
                        : resolvedModelValue,
                    models,
                    inherited: getEffectiveReasoningEffort(currentHarness),
                    current: displayedProperties.reasoningEffort,
                    fallbackHarnesses: {
                      step: fallbackHarness,
                      workflow: resolvedHarness,
                    },
                  })}
                  disabled={
                    fieldDisabled(PROMPT_PROPERTIES.REASONING_EFFORT) ||
                    harnessScopedOptionsDisabled
                  }
                  triggerTitle={harnessScopedTooltip ?? bulkEditDisabledReason}
                />
                {reasoningEffortNotes.length > 0 && (
                  <FieldDiagnostic
                    id="prop-reasoning-effort-diagnostic"
                    diagnostics={reasoningEffortNotes}
                    className="mt-1"
                  />
                )}
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-execution-mode"
                  className="text-xs font-semibold uppercase text-description-fg"
                  title={EXECUTION_MODE_HELP_TEXT}
                >
                  Execution Mode
                </label>
                <WorkflowVariableValue
                  value={displayedProperties.executionMode}
                  label="Execution Mode"
                  onClear={() =>
                    setProperty(PROMPT_PROPERTIES.EXECUTION_MODE, undefined)
                  }
                >
                  <CustomSelect
                    {...harnessValueAction}
                    id="prop-execution-mode"
                    schemaPath="executionMode"
                    triggerAriaLabel="Execution Mode"
                    value={
                      displayedProperties.executionMode ??
                      INHERIT_DEFAULT_OPTION
                    }
                    onChange={(v) =>
                      setProperty(
                        PROMPT_PROPERTIES.EXECUTION_MODE,
                        v === INHERIT_DEFAULT_OPTION
                          ? undefined
                          : (v as ExecutionMode)
                      )
                    }
                    options={[
                      {
                        value: INHERIT_DEFAULT_OPTION,
                        label: defaultExecutionModeLabel,
                        pseudo: { omit: true },
                      },
                      ...toSelectOptions(
                        EXECUTION_MODE_OPTIONS_META,
                        "executionMode"
                      ),
                    ]}
                    disabled={fieldDisabled(PROMPT_PROPERTIES.EXECUTION_MODE)}
                    triggerTitle={bulkEditDisabledReason}
                  />
                </WorkflowVariableValue>
              </div>
            </DrawerRow>

            {/* Row 2: Agent + Skills */}
            <DrawerRow narrow={isNarrow}>
              {/* Agent — single flat dropdown: Default / None / each agent */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-agent"
                  title={schemaFieldTitle("Agent", "agent")}
                  className="text-xs font-semibold uppercase text-description-fg cursor-help"
                >
                  Agent
                </label>
                <CustomSelect
                  {...harnessValueAction}
                  id="prop-agent"
                  schemaPath="agent"
                  triggerAriaLabel="Agent"
                  value={
                    (displayedProperties.agent as unknown) === MIXED_VALUE
                      ? BULK_MIXED_OPTION
                      : displayedProperties.agent === undefined
                        ? INHERIT_DEFAULT_OPTION
                        : displayedProperties.agent === null
                          ? NONE_OPTION
                          : displayedProperties.agent
                  }
                  onChange={(v) => {
                    if (v === BULK_MIXED_OPTION) {
                      clearBulkPatchField(PROMPT_PROPERTIES.AGENT);
                    } else if (v === INHERIT_DEFAULT_OPTION) {
                      setProperty(PROMPT_PROPERTIES.AGENT, undefined);
                    } else if (v === NONE_OPTION) {
                      setProperty(PROMPT_PROPERTIES.AGENT, null);
                    } else {
                      setProperty(PROMPT_PROPERTIES.AGENT, v);
                    }
                  }}
                  options={[
                    ...((displayedProperties.agent as unknown) === MIXED_VALUE
                      ? [{ value: BULK_MIXED_OPTION, label: "(mixed)" }]
                      : []),
                    ...toSelectOptions(
                      AGENT_SELECTION_OPTIONS_META,
                      "agent"
                    ).map((option) =>
                      option.value === INHERIT_DEFAULT_OPTION
                        ? { ...option, label: defaultAgentLabel }
                        : option
                    ),
                    ...availableAgents.map((agent) =>
                      toAgentSelectOption(agent, agent.name)
                    ),
                  ]}
                  namespace={DROPDOWN_NAMESPACES.AGENT}
                  hiddenValues={
                    hiddenDropdownOptions[DROPDOWN_NAMESPACES.AGENT] ?? []
                  }
                  onHideOption={(v) =>
                    hideDropdownOption(DROPDOWN_NAMESPACES.AGENT, v)
                  }
                  onUnhideOption={(v) =>
                    unhideDropdownOption(DROPDOWN_NAMESPACES.AGENT, v)
                  }
                  nonHideableValues={[INHERIT_DEFAULT_OPTION]}
                  warning={agentWarn ?? undefined}
                  disabled={
                    fieldDisabled(PROMPT_PROPERTIES.AGENT) ||
                    harnessScopedOptionsDisabled
                  }
                  triggerTitle={harnessScopedTooltip ?? bulkEditDisabledReason}
                />
              </div>

              {/* Skills — hybrid dropdown with Default/None keywords + checkbox list */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-skills"
                  title={schemaFieldTitle("Skills", "skills")}
                  className="text-xs font-semibold uppercase text-description-fg cursor-help"
                >
                  Skills
                </label>
                <SkillsSelect
                  {...harnessValueAction}
                  id="prop-skills"
                  schemaPath="skills"
                  triggerAriaLabel="Skills"
                  value={
                    (displayedProperties.skills as unknown) === MIXED_VALUE
                      ? undefined
                      : (displayedProperties.skills as
                          string[] | null | undefined)
                  }
                  onChange={(v) => setProperty(PROMPT_PROPERTIES.SKILLS, v)}
                  availableSkills={availableSkills.map(toSkillSelectOption)}
                  defaultLabel={defaultSkillsLabel}
                  warning={skillsWarn ?? undefined}
                  disabled={
                    fieldDisabled(PROMPT_PROPERTIES.SKILLS) ||
                    harnessScopedOptionsDisabled
                  }
                  disabledReason={
                    harnessScopedTooltip ?? bulkEditDisabledReason
                  }
                  mixed={
                    (displayedProperties.skills as unknown) === MIXED_VALUE
                  }
                  onSelectMixed={() =>
                    clearBulkPatchField(PROMPT_PROPERTIES.SKILLS)
                  }
                />
              </div>
            </DrawerRow>

            {/* Additional Args */}
            <DrawerRow narrow={isNarrow}>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="prop-additional-args-mode"
                  className="text-xs font-semibold uppercase text-description-fg"
                  title="Extra CLI flags appended to ctrlyoke's standard argument set. Only applies to CLI harnesses."
                >
                  Additional Args
                </label>
                <CustomSelect
                  {...harnessValueAction}
                  id="prop-additional-args-mode"
                  schemaPath="additionalArgs"
                  triggerAriaLabel="Additional Args"
                  value={additionalArgsMode}
                  onChange={(v) => {
                    if (v === BULK_MIXED_OPTION) {
                      clearBulkPatchField(PROMPT_PROPERTIES.ADDITIONAL_ARGS);
                    } else if (v === INHERIT_DEFAULT_OPTION) {
                      setProperty(PROMPT_PROPERTIES.ADDITIONAL_ARGS, undefined);
                    } else if (v === NONE_OPTION) {
                      setProperty(PROMPT_PROPERTIES.ADDITIONAL_ARGS, null);
                    } else {
                      setProperty(
                        PROMPT_PROPERTIES.ADDITIONAL_ARGS,
                        typeof displayedProperties.additionalArgs === "string"
                          ? displayedProperties.additionalArgs
                          : ""
                      );
                    }
                  }}
                  options={toSelectOptions(
                    ADDITIONAL_ARGS_SELECTION_OPTIONS_META,
                    "additionalArgs"
                  )
                    .map((option) =>
                      option.value === INHERIT_DEFAULT_OPTION
                        ? { ...option, label: defaultAdditionalArgsLabel }
                        : option
                    )
                    .concat(
                      (displayedProperties.additionalArgs as unknown) ===
                        MIXED_VALUE
                        ? [{ value: BULK_MIXED_OPTION, label: "(mixed)" }]
                        : []
                    )}
                  disabled={
                    fieldDisabled(PROMPT_PROPERTIES.ADDITIONAL_ARGS) ||
                    harnessScopedOptionsDisabled
                  }
                  triggerTitle={harnessScopedTooltip ?? bulkEditDisabledReason}
                />
                {/* Narrow mode: input always below the dropdown */}
                {isNarrow && (
                  <div
                    className={
                      isAdditionalArgsActive && !additionalArgsDisabled
                        ? ""
                        : "opacity-50 pointer-events-none"
                    }
                    title={
                      harnessScopedTooltip ??
                      bulkEditDisabledReason ??
                      additionalArgsTooltip
                    }
                  >
                    <AdditionalArgsEditor
                      id="prop-additional-args"
                      harnessId={currentHarness}
                      value={additionalArgsDisplayValue}
                      onChange={(value) =>
                        setProperty(PROMPT_PROPERTIES.ADDITIONAL_ARGS, value)
                      }
                      className="w-full text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border font-mono"
                    />
                  </div>
                )}
              </div>

              {/* Wide mode: input in the right column, aligned to bottom */}
              {!isNarrow && (
                <div
                  className={`flex flex-col justify-end ${
                    isAdditionalArgsActive && !additionalArgsDisabled
                      ? ""
                      : "opacity-50 pointer-events-none"
                  }`}
                  title={
                    harnessScopedTooltip ??
                    bulkEditDisabledReason ??
                    additionalArgsTooltip
                  }
                >
                  <AdditionalArgsEditor
                    id="prop-additional-args-wide"
                    harnessId={currentHarness}
                    value={additionalArgsDisplayValue}
                    onChange={(value) =>
                      setProperty(PROMPT_PROPERTIES.ADDITIONAL_ARGS, value)
                    }
                    className="w-full text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border font-mono"
                  />
                </div>
              )}
            </DrawerRow>

            {globalSettings.stepColorMode !== STEP_COLOR_MODES.NONE && (
              <DrawerRow narrow={isNarrow}>
                <StepColorField idPrefix="prop-step" />
                {!isNarrow && <div />}
              </DrawerRow>
            )}

            {/* Session group: resume, session id and prior context */}
            <h3 className="pt-1 text-xs font-semibold uppercase tracking-wide text-description-fg">
              Session
            </h3>
            <DrawerRow narrow={isNarrow}>
              {/* Resume Session — paired control with Session ID below */}
              <PropertyGroup className="flex flex-col gap-1">
                <label
                  htmlFor="prop-resume-session"
                  className="text-xs font-semibold uppercase text-description-fg"
                >
                  Resume Session
                </label>
                <WorkflowVariableValue
                  value={displayedProperties.resumeSession}
                  label="Resume Session"
                  onClear={() =>
                    setProperty(PROMPT_PROPERTIES.RESUME_SESSION, undefined)
                  }
                >
                  <CustomSelect
                    {...harnessValueAction}
                    id="prop-resume-session"
                    schemaPath="resumeSession"
                    triggerAriaLabel="Resume Session"
                    value={
                      displayedProperties.resumeSession === undefined
                        ? INHERIT_DEFAULT_OPTION
                        : displayedProperties.sessionId ===
                              SESSION_ID_SENTINELS.FINAL_STEP &&
                            displayedProperties.resumeSession
                          ? SESSION_ID_SENTINELS.FINAL_STEP
                          : displayedProperties.resumeSession
                            ? RESUME_SESSION_SELECTIONS.YES
                            : RESUME_SESSION_SELECTIONS.NO
                    }
                    onChange={(v) => {
                      const next = resumeSessionSelection(
                        v,
                        displayedProperties.sessionId
                      );
                      setProperty(
                        PROMPT_PROPERTIES.RESUME_SESSION,
                        next.resumeSession
                      );
                      setProperty(PROMPT_PROPERTIES.SESSION_ID, next.sessionId);
                    }}
                    disabled={Boolean(multiSelection)}
                    triggerTitle={bulkEditDisabledReason}
                    options={[
                      ...getResumeSessionOptions(defaultResumeSessionLabel),
                    ]}
                  />
                </WorkflowVariableValue>
                {/* Session ID — always visible, grayed out when not applicable */}
                <div
                  className={`mt-1 ${
                    isSessionIdActive ? "" : "opacity-50 pointer-events-none"
                  }`}
                  title={sessionIdTooltip}
                >
                  <input
                    type="text"
                    id="prop-session-id"
                    value={sessionIdDisplayValue}
                    disabled={Boolean(multiSelection)}
                    onChange={(e) =>
                      setProperty(PROMPT_PROPERTIES.SESSION_ID, e.target.value)
                    }
                    placeholder={
                      isSessionIdDefault
                        ? "Inherited from workflow"
                        : "Session ID, prompt number, or blank for auto-resume"
                    }
                    className="w-full px-2 py-1 text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border"
                    title="Enter session ID (UUID), prompt number (e.g., 1, 2, 3), or leave blank for auto-resume. Auto-resume continues the most recent session from an earlier prompt using the same harness."
                  />
                  {showAutoResumeHint && (
                    <AutoResumeStatusRow preview={autoResumePreview} />
                  )}
                </div>
              </PropertyGroup>

              {/* Prior Context */}
              <PropertyGroup className="flex flex-col gap-1">
                <label
                  htmlFor="prop-prior-context"
                  className="text-xs font-semibold uppercase text-description-fg"
                  title="Send prior step outputs with the prompt"
                >
                  Prior Context
                </label>
                <PriorContextSelect
                  id="prop-prior-context"
                  detailId="prop-prior-context-detail"
                  schemaPath="priorContext"
                  value={displayedProperties.priorContext}
                  detail={displayedProperties.priorContextDetail}
                  detailInheritLabel={defaultPriorContextDetailLabel}
                  detailDisabled={fieldDisabled(
                    PROMPT_PROPERTIES.PRIOR_CONTEXT_DETAIL
                  )}
                  onDetailChange={(detail) =>
                    setProperty(PROMPT_PROPERTIES.PRIOR_CONTEXT_DETAIL, detail)
                  }
                  onChange={(v) =>
                    setProperty(PROMPT_PROPERTIES.PRIOR_CONTEXT, v)
                  }
                  showDefault
                  defaultLabel={defaultPriorContextLabel}
                  disabled={fieldDisabled(PROMPT_PROPERTIES.PRIOR_CONTEXT)}
                  disabledReason={bulkEditDisabledReason}
                />
              </PropertyGroup>
            </DrawerRow>
          </div>
        )}

        {/* Page: Definitions — a step defines nothing; the workflow does */}
        {activePage === DRAWER_PAGES.DEFINITIONS && (
          <div className="space-y-2">
            <p className="text-xs text-description-fg">
              Variables and presets are defined on the workflow.
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                useUiStore
                  .getState()
                  .openWorkflowPropertiesPage(DRAWER_PAGES.DEFINITIONS, {
                    mobile: isMobile,
                  })
              }
            >
              Open workflow definitions
            </Button>
            {definitionUsesStep && (
              <StepDefinitionUses
                step={definitionUsesStep}
                linkedPresetName={editedLinkedStep?.state.preset}
                isMobile={isMobile}
              />
            )}
          </div>
        )}

        {/* Page: Validation */}
        {activePage === DRAWER_PAGES.VALIDATION && (
          <div className="space-y-4">
            {/* Pre-Condition Section */}
            <PropertyGroup>
              <label
                htmlFor="prop-pre-condition-mode"
                className="text-xs font-semibold uppercase text-description-fg"
                title="Runs a script before the prompt. Use to gate execution on a condition."
              >
                Pre-Condition
              </label>
              <ConditionSourceSelect
                id="prop-pre-condition-mode"
                schemaPath="preCondition"
                triggerAriaLabel="Pre-Condition"
                site={CONDITION_USE_SITES.PRE_CONDITION}
                conditions={conditionPresets}
                {...conditionPicker}
                libraryResolves
                value={preConditionSource}
                onChange={changePreConditionSource}
                inheritLabel={preConditionInheritLabel}
                allowCustom={!multiSelection}
                disabled={fieldDisabled(PROMPT_PROPERTIES.PRE_CONDITION)}
                triggerTitle={bulkEditDisabledReason}
              />
              <AnimatedSection
                visible={
                  !multiSelection &&
                  preConditionSource.kind === CONDITION_SOURCE_KINDS.CUSTOM
                }
              >
                <div className="space-y-3">
                  <ScriptConditionEditor
                    variant={PROMPT_PROPERTIES.PRE_CONDITION}
                    schemaPath="preCondition"
                    value={preConditionValue}
                    onChange={(updated) =>
                      setProperty(
                        PROMPT_PROPERTIES.PRE_CONDITION,
                        updated as import("../../../../types/CtrlYokeTypes").PreCondition
                      )
                    }
                    narrow={isNarrow}
                    idPrefix="prop-pre"
                  />
                </div>
              </AnimatedSection>
              {!multiSelection &&
                preConditionSource.kind === CONDITION_SOURCE_KINDS.PRESET &&
                isConditionReference(preConditionValue) && (
                  <PresetReferenceSummary
                    reference={preConditionValue}
                    conditions={resolvableConditions}
                    site={CONDITION_USE_SITES.PRE_CONDITION}
                    onChange={(next) =>
                      setProperty(PROMPT_PROPERTIES.PRE_CONDITION, next)
                    }
                    onCustomize={(condition) =>
                      setProperty(PROMPT_PROPERTIES.PRE_CONDITION, condition)
                    }
                    idPrefix="prop-pre"
                  />
                )}
            </PropertyGroup>

            {/* End Condition Section */}
            <PropertyGroup>
              <label
                htmlFor="prop-end-condition-mode"
                className="text-xs font-semibold uppercase text-description-fg"
                title="Validation runs after the prompt completes. Use to gate retries on a condition."
              >
                End Condition
              </label>
              <ConditionSourceSelect
                id="prop-end-condition-mode"
                schemaPath="endCondition"
                triggerAriaLabel="End Condition"
                site={CONDITION_USE_SITES.END_CONDITION}
                conditions={conditionPresets}
                {...conditionPicker}
                libraryResolves
                value={endConditionSource}
                onChange={changeEndConditionSource}
                inheritLabel={endConditionInheritLabel}
                allowCustom={!multiSelection}
                disabled={fieldDisabled(PROMPT_PROPERTIES.END_CONDITION)}
                triggerTitle={bulkEditDisabledReason}
              />
              <AnimatedSection
                visible={
                  !multiSelection &&
                  endConditionSource.kind === CONDITION_SOURCE_KINDS.CUSTOM
                }
              >
                <div className="space-y-3">
                  <ScriptConditionEditor
                    variant={PROMPT_PROPERTIES.END_CONDITION}
                    schemaPath="endCondition"
                    hasPreCondition={hasPreCondition}
                    value={endConditionValue}
                    onChange={(updated) =>
                      setEndCondition(
                        updated as import("../../store/editorStore").EndConditionConfig
                      )
                    }
                    narrow={isNarrow}
                    idPrefix="prop-end"
                  />
                </div>
              </AnimatedSection>
              {!multiSelection &&
                endConditionSource.kind === CONDITION_SOURCE_KINDS.PRESET &&
                isConditionReference(endConditionValue) && (
                  <PresetReferenceSummary
                    reference={endConditionValue}
                    conditions={resolvableConditions}
                    site={CONDITION_USE_SITES.END_CONDITION}
                    onChange={(next) =>
                      setProperty(PROMPT_PROPERTIES.END_CONDITION, next)
                    }
                    onCustomize={(condition) =>
                      setProperty(PROMPT_PROPERTIES.END_CONDITION, condition)
                    }
                    idPrefix="prop-end"
                  />
                )}
            </PropertyGroup>

            {/* Error Behavior Section */}
            <PropertyGroup>
              <label
                htmlFor="prop-error-behavior-mode"
                className="text-xs font-semibold uppercase text-description-fg"
                title="Controls what happens when a pre-condition, prompt/harness, end-condition, or script step encounters an internal error."
              >
                Error Behavior
              </label>
              <CustomSelect
                id="prop-error-behavior-mode"
                schemaPath="errorBehavior"
                triggerAriaLabel="Error Behavior"
                value={errorBehaviorMode}
                onChange={(v) => {
                  if (v === PROPERTY_EDITOR_MODES.INHERIT) {
                    setProperty(PROMPT_PROPERTIES.ERROR_BEHAVIOR, undefined);
                  } else {
                    setProperty(PROMPT_PROPERTIES.ERROR_BEHAVIOR, {
                      onError: CONDITION_ACTIONS.STOP_WORKFLOW,
                    } as ErrorBehavior);
                  }
                }}
                options={errorBehaviorOptions}
                disabled={fieldDisabled(PROMPT_PROPERTIES.ERROR_BEHAVIOR)}
                triggerTitle={bulkEditDisabledReason}
              />
              <AnimatedSection
                visible={errorBehaviorMode === PROPERTY_EDITOR_MODES.CUSTOM}
              >
                <div className="space-y-3">
                  <ErrorBehaviorEditor
                    schemaPath="errorBehavior"
                    value={displayedProperties.errorBehavior}
                    onChange={(updated) =>
                      setProperty(PROMPT_PROPERTIES.ERROR_BEHAVIOR, updated)
                    }
                    disabled={fieldDisabled(PROMPT_PROPERTIES.ERROR_BEHAVIOR)}
                    idPrefix="prop-error"
                    onClearVariable={() =>
                      setProperty(PROMPT_PROPERTIES.ERROR_BEHAVIOR, undefined)
                    }
                  />
                </div>
              </AnimatedSection>
            </PropertyGroup>
          </div>
        )}

        {/* Page: MCP */}
        {activePage === DRAWER_PAGES.MCP && (
          <div className="space-y-2">
            <McpServersEditor
              controlId="prop-mcp-servers"
              value={displayedProperties.mcpServers as McpServersValue}
              onChange={(v) => setProperty(PROMPT_PROPERTIES.MCP_SERVERS, v)}
              defaultLabel={defaultMcpServersLabel}
              inheritedValue={resolvedMcpServers as McpServersValue}
              diagnostics={mcpDiagnostics}
            />
          </div>
        )}

        {/* Page: Permissions */}
        {activePage === DRAWER_PAGES.PERMISSIONS && (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="flex-1 flex flex-col min-h-0 gap-2">
              {/* Sandbox group: Mode only means something while the sandbox is On. */}
              <PropertyGroup>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="prop-sandbox"
                    className="text-xs font-semibold uppercase text-description-fg"
                  >
                    {SANDBOX_UI_LABELS.FIELD}
                  </label>
                  <CustomSelect
                    id="prop-sandbox"
                    schemaPath="sandbox"
                    triggerAriaLabel={SANDBOX_UI_LABELS.FIELD}
                    value={sandboxSelectionFromValue(
                      displayedProperties.sandbox
                    )}
                    onChange={(value) =>
                      setProperty(
                        PROMPT_PROPERTIES.SANDBOX,
                        sandboxValueFromSelection(value)
                      )
                    }
                    options={sandboxSelectOptions(inheritedSandbox)}
                    disabled={fieldDisabled(PROMPT_PROPERTIES.SANDBOX)}
                  />
                  {sandboxSupport && (
                    <FieldDiagnostic
                      id="prop-sandbox-diagnostic"
                      diagnostics={[sandboxSupport]}
                      className="mt-1"
                    />
                  )}
                </div>
                <AnimatedSection visible={sandboxModeVisible}>
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="prop-sandbox-mode"
                      className="text-xs font-semibold uppercase text-description-fg"
                    >
                      {SANDBOX_UI_LABELS.MODE_FIELD}
                    </label>
                    <CustomSelect
                      id="prop-sandbox-mode"
                      schemaPath="sandboxMode"
                      triggerAriaLabel={SANDBOX_UI_LABELS.MODE_FIELD}
                      value={sandboxModeSelectionFromValue(
                        displayedProperties.sandboxMode
                      )}
                      onChange={(value) =>
                        setProperty(
                          PROMPT_PROPERTIES.SANDBOX_MODE,
                          sandboxModeValueFromSelection(value)
                        )
                      }
                      options={sandboxModeSelectOptions(
                        workflowProperties.sandboxMode ??
                          globalSettings.sandboxMode
                      )}
                      disabled={fieldDisabled(PROMPT_PROPERTIES.SANDBOX_MODE)}
                    />
                  </div>
                </AnimatedSection>
              </PropertyGroup>

              {/* Secrets — workflow grants plus locked inline !NAME references */}
              <div className="flex flex-col gap-1">
                <SecretGrantsEditor
                  value={displayedProperties.secrets}
                  inheritedValue={resolvedSecrets}
                  inlineSecretNames={inlineSecretNames}
                  onChange={(secrets) =>
                    setProperty(PROMPT_PROPERTIES.SECRETS, secrets)
                  }
                  idPrefix="prop-secrets"
                  title="Grant named credentials to this prompt. Inline !NAME references in prompt text are always granted. Reset all to inherit to remove the prompt override."
                />
              </div>

              {/* Permission Mode sits in one group with the lists it governs. */}
              <PropertyGroup className="shrink-0 flex flex-col gap-2">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="prop-permission-mode"
                    className="text-xs font-semibold uppercase text-description-fg"
                    title="Tool permission mode override for this prompt"
                  >
                    Tool Permission Mode
                  </label>
                  <CustomSelect
                    {...permissionsValueAction}
                    id="prop-permission-mode"
                    schemaPath="toolPermissions.mode"
                    triggerAriaLabel="Tool Permission Mode"
                    value={
                      displayedProperties.toolPermissions === undefined
                        ? INHERIT_DEFAULT_OPTION
                        : displayedProperties.toolPermissions === null
                          ? PERMISSION_MODES.NONE
                          : (displayedProperties.toolPermissions.mode ??
                            PERMISSION_MODES.ALLOW_ALL)
                    }
                    onChange={(v) => {
                      if (v === INHERIT_DEFAULT_OPTION) {
                        setProperty(
                          PROMPT_PROPERTIES.TOOL_PERMISSIONS,
                          undefined
                        );
                      } else {
                        const current =
                          (displayedProperties.toolPermissions as
                            ToolPermissionsOverride | undefined) || {};
                        setProperty(PROMPT_PROPERTIES.TOOL_PERMISSIONS, {
                          ...current,
                          mode: v as ToolPermissionMode,
                        });
                      }
                    }}
                    options={[
                      {
                        value: INHERIT_DEFAULT_OPTION,
                        label: defaultPermissionsLabel,
                        pseudo: { omit: true },
                      },
                      ...toSelectOptions(
                        PERMISSION_MODE_OPTIONS_META,
                        "toolPermissions.mode"
                      ),
                    ]}
                    warning={
                      modeDiagnostics.find(
                        (diagnostic) =>
                          diagnostic.severity ===
                          COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
                      )?.message
                    }
                    warningId="prop-permission-mode-diagnostic"
                    disabled={
                      fieldDisabled(PROMPT_PROPERTIES.TOOL_PERMISSIONS) ||
                      harnessScopedOptionsDisabled
                    }
                    triggerTitle={
                      harnessScopedTooltip ?? bulkEditDisabledReason
                    }
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="prop-headless-approvals"
                    className="text-xs font-semibold uppercase text-description-fg"
                    title="How headless Claude Code and Qwen Code handle human approval requests."
                  >
                    Headless Approval Requests
                  </label>
                  <CustomSelect
                    {...permissionsValueAction}
                    id="prop-headless-approvals"
                    schemaPath="toolPermissions.headlessApprovals"
                    triggerAriaLabel="Headless Approval Requests"
                    value={
                      displayedProperties.toolPermissions === undefined
                        ? INHERIT_DEFAULT_OPTION
                        : (displayedProperties.toolPermissions
                            ?.headlessApprovals ?? INHERIT_DEFAULT_OPTION)
                    }
                    onChange={(value) => {
                      if (value === INHERIT_DEFAULT_OPTION) {
                        clearHeadlessApprovalPermissionField(
                          "headlessApprovals"
                        );
                      } else {
                        setProperty(PROMPT_PROPERTIES.TOOL_PERMISSIONS, {
                          ...buildHeadlessApprovalPermissionOverride(),
                          headlessApprovals: value as HeadlessApprovalPolicy,
                        });
                      }
                    }}
                    options={[
                      {
                        value: INHERIT_DEFAULT_OPTION,
                        label: `Inherit (${inheritedHeadlessApprovalPolicy})`,
                        pseudo: { omit: true },
                      },
                      ...toSelectOptions(
                        HEADLESS_APPROVAL_POLICY_OPTIONS_META,
                        "toolPermissions.headlessApprovals"
                      ),
                    ]}
                    disabled={
                      displayedProperties.toolPermissions === null ||
                      fieldDisabled(PROMPT_PROPERTIES.TOOL_PERMISSIONS) ||
                      harnessScopedOptionsDisabled
                    }
                    triggerTitle={
                      harnessScopedTooltip ?? bulkEditDisabledReason
                    }
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="prop-headless-approval-timeout"
                      className="text-xs font-semibold uppercase text-description-fg"
                      title="Maximum time to wait for an answer to a headless approval request."
                    >
                      Approval Timeout (seconds)
                    </label>
                    {displayedProperties.toolPermissions &&
                      typeof displayedProperties.toolPermissions === "object" &&
                      displayedProperties.toolPermissions
                        .headlessApprovalTimeoutSec !== undefined && (
                        <button
                          type="button"
                          className="text-xs text-description-fg underline hover:text-foreground"
                          onClick={() =>
                            clearHeadlessApprovalPermissionField(
                              "headlessApprovalTimeoutSec"
                            )
                          }
                        >
                          Inherit
                        </button>
                      )}
                  </div>
                  <input
                    id="prop-headless-approval-timeout"
                    type="number"
                    min={1}
                    max={600}
                    step={1}
                    value={headlessApprovalTimeoutDraft}
                    aria-label="Headless approval timeout in seconds"
                    disabled={
                      displayedProperties.toolPermissions === null ||
                      fieldDisabled(PROMPT_PROPERTIES.TOOL_PERMISSIONS) ||
                      harnessScopedOptionsDisabled
                    }
                    title={harnessScopedTooltip ?? bulkEditDisabledReason}
                    onChange={(event) =>
                      setHeadlessApprovalTimeoutDraft(event.target.value)
                    }
                    onBlur={() => {
                      const parsed = Number(headlessApprovalTimeoutDraft);
                      const value = Number.isFinite(parsed)
                        ? Math.max(1, Math.min(600, Math.round(parsed)))
                        : inheritedHeadlessApprovalTimeoutSec;
                      setHeadlessApprovalTimeoutDraft(String(value));
                      setProperty(PROMPT_PROPERTIES.TOOL_PERMISSIONS, {
                        ...buildHeadlessApprovalPermissionOverride(),
                        headlessApprovalTimeoutSec: value,
                      });
                    }}
                    className="w-full max-w-32 rounded-sm border border-input-border bg-input-bg px-2 py-1 text-xs text-input-fg focus:border-focus-border focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>

                {/* Allowed / Denied Tools textareas — always visible, disabled by mode */}
                {(() => {
                  const effectivePermMode = resolvedPermMode;
                  const isInheriting =
                    displayedProperties.toolPermissions === undefined;
                  const allowedDisabled =
                    isInheriting ||
                    !permissionModeAllowsAllowedTools(effectivePermMode) ||
                    fieldDisabled(PROMPT_PROPERTIES.TOOL_PERMISSIONS) ||
                    harnessScopedOptionsDisabled;
                  const deniedDisabled =
                    isInheriting ||
                    fieldDisabled(PROMPT_PROPERTIES.TOOL_PERMISSIONS) ||
                    harnessScopedOptionsDisabled ||
                    effectivePermMode ===
                      PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL ||
                    effectivePermMode === PERMISSION_MODES.NONE;

                  return (
                    <div className="flex flex-col">
                      <div
                        className={`flex gap-2 ${isNarrow ? "flex-col" : "flex-row"}`}
                      >
                        {/* Allowed Tools */}
                        <div className="flex-1 min-w-0 flex flex-col gap-1">
                          <label
                            htmlFor="prop-allowed-tools"
                            className="text-xs font-semibold uppercase text-description-fg"
                            title="Tool patterns to allow (one per line). Currently supported by Copilot CLI, Claude CLI, Qwen Code, and OpenCode; Qwen is inline and OpenCode uses OPENCODE_CONFIG_CONTENT."
                          >
                            Allowed Tools
                          </label>
                          <textarea
                            id="prop-allowed-tools"
                            value={(
                              (
                                displayedProperties.toolPermissions as
                                  ToolPermissionsOverride | undefined
                              )?.allowedTools ?? []
                            ).join("\n")}
                            onChange={(e) => {
                              const current =
                                (displayedProperties.toolPermissions as
                                  ToolPermissionsOverride | undefined) || {};
                              setProperty(PROMPT_PROPERTIES.TOOL_PERMISSIONS, {
                                ...current,
                                allowedTools: e.target.value.split("\n"),
                              });
                            }}
                            disabled={allowedDisabled}
                            title={
                              harnessScopedTooltip ?? bulkEditDisabledReason
                            }
                            aria-describedby={
                              allowedDiagnostics.length > 0
                                ? "prop-allowed-tools-diagnostic"
                                : undefined
                            }
                            placeholder={"read\nglob\ngrep"}
                            className={`h-24 shrink-0 w-full px-2 py-1 text-xs bg-input-bg text-input-fg border ${fieldValidationBorderClass(allowedDiagnostics)} rounded-sm focus:outline-hidden focus:border-focus-border resize-none font-mono${
                              allowedDisabled
                                ? " opacity-50 cursor-not-allowed"
                                : ""
                            }`}
                          />
                          <FieldDiagnostic
                            id="prop-allowed-tools-diagnostic"
                            diagnostics={allowedDiagnostics.map((diagnostic) =>
                              toFieldDiagnostic(
                                diagnostic,
                                formatCompatibilitySource(diagnostic.sourceTier)
                              )
                            )}
                          />
                        </div>

                        {/* Denied Tools */}
                        <div className="flex-1 min-w-0 flex flex-col gap-1">
                          <label
                            htmlFor="prop-denied-tools"
                            className="text-xs font-semibold uppercase text-description-fg"
                            title="Tool patterns to deny (one per line, takes precedence over allow list). Codex and Antigravity do not enforce these lists."
                          >
                            Denied Tools
                          </label>
                          <textarea
                            id="prop-denied-tools"
                            value={(
                              (
                                displayedProperties.toolPermissions as
                                  ToolPermissionsOverride | undefined
                              )?.deniedTools ?? []
                            ).join("\n")}
                            onChange={(e) => {
                              const current =
                                (displayedProperties.toolPermissions as
                                  ToolPermissionsOverride | undefined) || {};
                              setProperty(PROMPT_PROPERTIES.TOOL_PERMISSIONS, {
                                ...current,
                                deniedTools: e.target.value.split("\n"),
                              });
                            }}
                            disabled={deniedDisabled}
                            title={
                              harnessScopedTooltip ?? bulkEditDisabledReason
                            }
                            aria-describedby={
                              deniedDiagnostics.length > 0
                                ? "prop-denied-tools-diagnostic"
                                : undefined
                            }
                            placeholder={"shell(rm:*)\nwrite"}
                            className={`h-24 shrink-0 w-full px-2 py-1 text-xs bg-input-bg text-input-fg border ${fieldValidationBorderClass(deniedDiagnostics)} rounded-sm focus:outline-hidden focus:border-focus-border resize-none font-mono${
                              deniedDisabled
                                ? " opacity-50 cursor-not-allowed"
                                : ""
                            }`}
                          />
                          <FieldDiagnostic
                            id="prop-denied-tools-diagnostic"
                            diagnostics={deniedDiagnostics.map((diagnostic) =>
                              toFieldDiagnostic(
                                diagnostic,
                                formatCompatibilitySource(diagnostic.sourceTier)
                              )
                            )}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </PropertyGroup>
            </div>
          </div>
        )}

        {/* Page: Hooks */}
        {activePage === DRAWER_PAGES.HOOKS && (
          <div className="space-y-2">
            <HooksEditor
              schemaPath="hooks"
              value={displayedProperties.hooks}
              onChange={(v) => setProperty(PROMPT_PROPERTIES.HOOKS, v)}
              inheritedValue={resolvedHooks}
              diagnostics={hookDiagnostics}
            />
          </div>
        )}
      </div>
    </div>
  );
};
