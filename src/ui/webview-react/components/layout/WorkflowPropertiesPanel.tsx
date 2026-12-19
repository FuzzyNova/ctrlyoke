import { BUILT_IN_CONDITION_PRESETS } from "@root/types/BuiltInConditionPresets";
import { BUILT_IN_WORKTREE_PRESETS } from "@root/types/BuiltInWorktreePresets";
import { resetPresets, seedPresets } from "@root/types/PresetSeeding";
import {
  countPresetReferences,
  countStepPresetReferences,
  stepPresetReferenceNames,
  countWorktreePresetReferences,
} from "@root/types/ConditionPresetUsage";
import { ConditionPresetsEditor } from "../shared/ConditionPresetsEditor";
import { WorktreePresetsEditor } from "../shared/WorktreePresetsEditor";
import { StepPresetsEditor } from "../shared/StepPresetsEditor";
import { openPresetInEditor } from "@utils/presetEditor";
import { reasoningEffortPickerOptions } from "@utils/reasoningEffortPicker";
import {
  replaceWorkflowStepPresets,
  saveWorkflowStepPreset,
} from "@utils/workflowStepPresetMutation";
import { BUILT_IN_STEP_PRESETS } from "@root/types/BuiltInStepPresets";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import { SETTINGS_CATALOG } from "../settings/settingsCatalog";
import { canSaveReferenceAsDefault } from "@root/types/SettingsDefaultConditions";
import { includesCtrlYokeServer } from "@root/types/ExecutionPropertyResolver";
import { useConditionPresetPicker } from "@hooks/useConditionPresetPicker";
import { useWorkflowPropertiesHarnessLabel } from "@hooks/useWorkflowEffectiveHarness";
import { HarnessIcon } from "../shared/HarnessIcon";
import {
  canSaveWorktreeReferenceAsDefault,
  settingsWorktreeLibrary,
} from "@root/types/SettingsDefaultWorktree";
import { presetToCopyIn } from "@utils/presetPickerOptions";
import {
  PresetIncludeCheckbox,
  PresetRowControls,
} from "../shared/PresetRowControls";
import React, {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { WorkflowVariableValue } from "@components/shared/WorkflowVariableValue";
import type {
  ErrorBehavior,
  UserHookConfig,
  WorkflowUsageGuard,
  WorktreeConfig,
  WorktreePreset,
  WorktreePresets,
} from "@root/types/CtrlYokeTypes";
import { EXECUTION_PROPERTY_KEYS } from "@root/types/CtrlYokeTypes";
import { resolveWorkflowUsageGuard } from "@root/types/ExecutionPropertyResolver";
import type { InlineInheritableKey } from "@root/types/WebviewMessageTypes";
import type { PresetsPatch } from "@root/types/PresetsPatch";
import {
  CONDITION_USE_SITES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  PANEL_SHORTCUT_TARGETS,
  TRUST_DECISIONS,
  WORKFLOW_PROPERTY_KEYS,
} from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { useTouchTap } from "@hooks/useTouchTap";
import {
  useSettingsStore,
  resolvedGlobalWorktree,
  type WorkflowProperties,
  type EditableWorkflowProperties,
  type GlobalSettings,
} from "../../store/settingsStore";
import { useWorkflowStore } from "../../store/workflowStore";
import { useUiStore } from "../../store/uiStore";
import { useVsCodeApi } from "../../hooks/useVsCodeApi";
import { useElementNarrow } from "../../hooks/useElementNarrow";
import { useScrollFocusedFieldIntoView } from "../../hooks/useScrollFocusedFieldIntoView";
import { useIsWorkflowPropertiesReadOnly } from "../../hooks/useIsWorkflowPropertiesReadOnly";
import {
  useIsEditableRunModeFrame,
  useIsViewingInlineProjection,
  useIsViewingRunModeFrame,
} from "../../hooks/useIsViewingInlineProjection";
import { InlineInheritedSourceNote } from "../shared/InlineInheritedSourceNote";
import { InlineTrustedRootsReadOnly } from "../shared/InlineTrustedRootsReadOnly";
import { usePropertiesTabOverrides } from "../../hooks/usePropertiesTabOverrides";
import { useCompatibilityDiagnostics } from "../../hooks/useCompatibilityDiagnostics";
import { permissionModeAllowsAllowedTools } from "../shared/permissionUtils";
import { usePickerShortcutRequest } from "../../hooks/usePickerShortcutRequest";
import {
  MESSAGE_TYPES,
  SESSION_ID_SENTINELS,
  CONDITION_ACTIONS,
  type PriorContext,
  type HarnessId,
  type ToolPermissionMode,
  type HeadlessApprovalPolicy,
} from "../../types/messages";
import {
  DROPDOWN_NAMESPACES,
  getResumeSessionOptions,
} from "../../types/dropdownNamespaces";
import { useModelDropdownHiding } from "../../hooks/useModelDropdownHiding";
import { triggerPanelAnimation } from "@utils/panelAnimation";
import { topInlineFrame } from "@utils/viewAddress";
import { defaultModelForHarness } from "@utils/harnessChangeCascade";
import {
  PanelBar,
  PageTitle,
  CustomSelect,
  toAgentSelectOption,
  toSkillSelectOption,
  MultiCheckboxDropdown,
  HarnessDropdown,
  PriorContextSelect,
  DrawerTabBar,
  DrawerRow,
  PropertyGroup,
  McpServersEditor,
  type McpServersValue,
  FieldDiagnostic,
  CompatibilitySummary,
  ErrorBehaviorEditor,
  UsageGuardEditor,
  initialUsageGuard,
  ScriptConditionEditor,
  type ScriptConditionValue,
  AdditionalArgsEditor,
  LimitSelect,
  KeyValueRowsEditor,
  TrustedRootsListEditor,
  AnimatedSection,
  WorktreeConfigEditor,
  WORKTREE_CONFIG_CHANGES,
  type WorktreeConfigChange,
  type SelectOption,
  SchemaFormField,
  AutoResumeStatusRow,
  ExitButton,
  HeaderResetAllButton,
  LabelActionLink,
  filterExplicitSecretGrants,
  useSecretGrantOptions,
} from "../shared";
import { ConditionSourceSelect } from "../shared/ConditionSourceSelect";
import {
  UnusedPresetsActions,
  unusedHiddenPresetNames,
  withoutPresets,
} from "../shared/PresetMcpControls";
import { PresetReferenceSummary } from "../shared/PresetReferenceSummary";
import { ManagePresetsLink } from "../shared/ManagePresetsLink";
import { OpenPresetLibraryButton } from "../shared/OpenPresetLibraryButton";
import {
  McpPresetSummary,
  countAgentPresets,
} from "../shared/McpPresetSummary";
import {
  CONDITION_SOURCE_KINDS,
  conditionSourceOf,
  isConditionReference,
  type ConditionSource,
} from "@utils/conditionPresetUi";
import {
  buildPresetRows,
  workflowOnlyPresetNames,
  togglePresetRow,
  workflowPresetsFromRows,
} from "@utils/presetRows";
import { HooksEditor } from "../shared/HooksEditor";
import { PermissionListEditor } from "../shared/PermissionListEditor";
import {
  DRAWER_PAGES,
  drawerPageTitle,
  knownDrawerPageOrDefault,
  type DrawerPage,
} from "../../types/drawerPages";
import {
  KEYBOARD_KEYS,
  EXECUTION_MODE_HELP_TEXT,
  WORKTREE_MODE_SELECTIONS,
  WORKTREE_MODES,
  PERMISSION_MODES,
  HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC,
  HEADLESS_APPROVAL_POLICIES,
  INHERIT_DEFAULT_OPTION,
  SANDBOX_UI_LABELS,
  resolveSandboxRequest,
  workflowSandboxModeVisible,
  REASONING_EFFORT_UI_LABELS,
  reasoningEffortSelectionFromValue,
  reasoningEffortValueFromSelection,
  sandboxModeSelectOptions,
  sandboxModeSelectionFromValue,
  sandboxModeValueFromSelection,
  sandboxSelectOptions,
  sandboxSelectionFromValue,
  sandboxValueFromSelection,
  PROMPT_PROPERTIES,
  PRIOR_CONTEXT_DETAILS,
  type PriorContextDetail,
  RESUME_SESSION_SELECTIONS,
  SETTING_PATHS,
  SETTING_SCOPES,
  STEP_PRESET_SAVE_TARGETS,
  TRUSTED_ROOTS_MODES,
  DEFAULT_MAX_STEPS,
  PICKER_SHORTCUT_TARGETS,
  type PickerShortcutTarget,
} from "../../../../types/DashboardConstants";
import { isUnlimited } from "../../../../utils/LimitUtils";
import {
  EXECUTION_MODE_OPTIONS_META,
  PERMISSION_MODE_OPTIONS_META,
  HEADLESS_APPROVAL_POLICY_OPTIONS_META,
  INLINE_SUB_WORKFLOW_WORKTREE_SELECTION_OPTIONS_META,
  TRUSTED_ROOTS_SELECTION_OPTIONS_META,
  WORKFLOW_AGENT_SELECTION_OPTIONS_META,
  WORKTREE_SELECTION_OPTIONS_META,
  toSelectOptions,
} from "../../../../types/SchemaUiMetadata";
import { getAutoResumePreview } from "../../utils/autoResumePreview";
import { holdsValueFieldPlaceholder } from "../../utils/wholeValueVariables";
import { parseSecretReferences } from "@root/utils/SecretReferenceParser";
import {
  clearedWorkflowPropertyKeys,
  postWorkflowDefinitionMutation,
} from "../../utils/workflowMutation";
import {
  agentWarning,
  modelWarning,
  skillsWarning,
} from "@utils/dropdownValidation";
import { fieldValidationBorderClass } from "@utils/fieldValidation";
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
  workflowPermissionDiagnostic,
} from "@utils/compatibilityDiagnostics";
import { Icon } from "../shared/Icon";
import { findKeyValueRowValueInput } from "../shared/KeyValueRowsEditor";
import { schemaFieldTitle } from "@utils/schemaPropertyLabels";
import { commitWorkflowVars } from "@utils/workflowVars";
import { toWorktreeObjectConfig } from "@root/utils/WorktreeConfigShape";
import { isWorktreePresetReference } from "@root/types/WorktreePresetResolver";
/** Single breakpoint (px) where the settings drawer switches to narrow layout */
const WORKFLOW_PANEL_BREAKPOINT = 400;
const WORKFLOW_VARS_EDITOR_ID = "settings-vars";
/** Opens every preset section on the Definitions page, so the three read alike. */
const PRESET_SECTION_INTRO =
  "Check a built-in or library preset to copy it into this workflow. Agents can use checked presets unless they're hidden from agents.";
/** Condition and worktree presets are referenced, so an edit reaches every use. */
const PRESET_EDITS_NOTE =
  "Editing a preset changes it everywhere this workflow uses it.";

// The sandbox pair has its own controls on the Permissions page; keep this
// panel's generic property guard scoped to the other execution properties.
type ExecutionPropertyKey = Exclude<
  (typeof EXECUTION_PROPERTY_KEYS)[number],
  "sandbox" | "sandboxMode"
>;
type TrustedRootsMode =
  (typeof TRUSTED_ROOTS_MODES)[keyof typeof TRUSTED_ROOTS_MODES];

function trustedRootsModeForValue(
  value: WorkflowProperties["trustedExternalRoots"]
): TrustedRootsMode {
  return value === undefined
    ? TRUSTED_ROOTS_MODES.INHERIT
    : value === null
      ? TRUSTED_ROOTS_MODES.NONE
      : TRUSTED_ROOTS_MODES.CUSTOM;
}

function isExecutionPropertyKey(
  property: keyof WorkflowProperties
): property is ExecutionPropertyKey {
  return (
    typeof property === "string" &&
    EXECUTION_PROPERTY_KEYS.includes(property as ExecutionPropertyKey)
  );
}

const STARTED_CHILD_SETTING_LOCK_REASON =
  "Can't change after the sub-workflow starts";

/** The Step presets editor writes through a message a started child's frame doesn't serve. */
const RUN_FRAME_STEP_PRESETS_LOCK_REASON =
  "Step presets can't be changed while a sub-workflow runs.";

const WORKFLOW_WORKTREE_OPTIONS = toSelectOptions(
  WORKTREE_SELECTION_OPTIONS_META,
  "worktree"
);
/** An inline workflow also offers "Parent's checkout" (no `worktree` key). */
const INLINE_WORKTREE_OPTIONS = toSelectOptions(
  INLINE_SUB_WORKFLOW_WORKTREE_SELECTION_OPTIONS_META,
  "worktree"
);

/**
 * The root's selector offers Inherit only while the settings default names a
 * preset, so the entry can say which (`Inherit (<preset>)`).
 */
const ROOT_INHERIT_DEFAULT_OPTIONS: SelectOption[] = [
  {
    ...INLINE_WORKTREE_OPTIONS.find(
      (option) => option.value === WORKTREE_MODE_SELECTIONS.INHERIT
    )!,
    description: "Uses the worktree set as the default in settings",
  },
  ...WORKFLOW_WORKTREE_OPTIONS,
];

const BUTTON_STATE = {
  IDLE: "idle",
  SUCCESS: "success",
  FADING: "fading",
} as const;
type ButtonState = (typeof BUTTON_STATE)[keyof typeof BUTTON_STATE];

/**
 * Set as Default link with animation
 */
const SetAsDefaultButton: React.FC<{
  property: string;
  show: boolean;
  onSetDefault: () => void;
}> = ({ property, show, onSetDefault }) => {
  const [state, setState] = useState<ButtonState>(BUTTON_STATE.IDLE);
  const isInlineProjection = useIsViewingInlineProjection();

  const handleClick = useCallback(() => {
    onSetDefault();
    setState(BUTTON_STATE.SUCCESS);
    setTimeout(() => setState(BUTTON_STATE.FADING), 2000);
    setTimeout(() => setState(BUTTON_STATE.IDLE), 2300);
  }, [onSetDefault]);

  // Defaults are for new workflows, and the host refuses SET_AS_DEFAULT while
  // an inline workflow is open. Say where the value comes from instead.
  if (isInlineProjection) {
    return <InlineInheritedSourceNote property={property} overrides={show} />;
  }

  if (!show && state === BUTTON_STATE.IDLE) return null;

  return (
    <LabelActionLink
      onClick={handleClick}
      className={`${
        state === BUTTON_STATE.SUCCESS ? "text-indicator-success" : ""
      } ${state === BUTTON_STATE.FADING ? "opacity-0" : ""}`}
      title="Set this as the default for new workflows"
    >
      {state === BUTTON_STATE.SUCCESS ? "✓ Default" : "Set as Default"}
    </LabelActionLink>
  );
};

/** Form field wrapper with label and description. */
const FormField = SchemaFormField;

/** The drawer page each workflow-level picker shortcut's control lives on. */
const WORKFLOW_PICKER_SHORTCUT_PAGES = {
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS]: DRAWER_PAGES.HARNESS,
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_MODEL]: DRAWER_PAGES.HARNESS,
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_RESUME]: DRAWER_PAGES.HARNESS,
} as const satisfies Partial<Record<PickerShortcutTarget, DrawerPage>>;

type WorkflowPickerShortcutTarget = keyof typeof WORKFLOW_PICKER_SHORTCUT_PAGES;

const WORKFLOW_PICKER_SHORTCUT_TARGETS = Object.keys(
  WORKFLOW_PICKER_SHORTCUT_PAGES
) as WorkflowPickerShortcutTarget[];

/**
 * WorkflowPropertiesPanel Component
 *
 * Collapsible panel for configuring:
 * - Harness settings (harness, model, agent)
 * - Workflow properties (execution mode, resume session, dynamic workflow)
 * - End condition configuration
 * - Quick access to VS Code settings
 */
const WorkflowPropertiesPanelInner: React.FC<{
  panelBarOrientation?: "horizontal" | "vertical";
  onRequestClose?: () => void;
}> = ({ panelBarOrientation = "vertical", onRequestClose }) => {
  const vscode = useVsCodeApi();
  // In mobile mode (onRequestClose present), the panel renders as a
  // full-screen overlay instead of a collapsible docked panel.
  const isMobileMode = Boolean(onRequestClose);
  const {
    settingsCollapsed,
    toggleSettingsCollapse,
    hiddenDropdownOptions,
    hideDropdownOption,
    unhideDropdownOption,
    loadedWorkflows,
    activeWorkflowId,
  } = useUiStore();
  const activeWorkflow = loadedWorkflows.find(
    (workflow) => workflow.id === activeWorkflowId
  );
  const workflowFileName = useWorkflowStore((s) => s.fileName);

  // Inside an inline workflow: values layer under the parent's.
  const isInlineProjection = useIsViewingInlineProjection();
  const isRunModeFrame = useIsViewingRunModeFrame();
  const isEditableRunModeFrame = useIsEditableRunModeFrame();
  const frame = useUiStore(topInlineFrame);
  const isFileFrame = frame?.fileChild === true;
  // CLI-managed, deleted, system-generated, or a started inline workflow.
  const readOnly = useIsWorkflowPropertiesReadOnly();
  const inheritedLayer = useSettingsStore((s) => s.inheritedWorkflowProperties);
  const {
    availableAgents,
    availableSkills,
    harnessStatus: harnessStatus,
    globalSettings,
    workflowProperties,
    getModelsForHarness: getModelsForHarness,
    getEffectiveModel,
    getEffectiveExecutionMode,
    getEffectiveReasoningEffort,
    getEffectiveWorktreeSelection,
    getEffectiveAgent,
    getEffectiveSkills,
    getEffectiveSecrets,
    getEffectiveResumeSession,
    getEffectiveMcpServers,
    getEffectiveHooks,
    getEffectivePriorContext,
    getEffectiveAdditionalArgs,
    getEffectiveTrustedExternalRoots,
  } = useSettingsStore();
  // The top-level workflow's set; undefined when it sets none (the live roots).
  const inheritedTrustedRoots = getEffectiveTrustedExternalRoots();
  const workflowVars = workflowProperties.vars ?? {};

  // New workflows do not have a working-file override until their first edit.
  // Render their effective validation defaults without losing an explicit null,
  // which means the workflow deliberately disables the configured default.
  const effectiveEndCondition =
    workflowProperties.endCondition !== undefined
      ? workflowProperties.endCondition
      : globalSettings.defaultEndCondition;
  const effectivePreCondition =
    workflowProperties.preCondition !== undefined
      ? workflowProperties.preCondition
      : globalSettings.defaultPreCondition;
  // Omitted runs with the settings default; null turns the guard off over it.
  const effectiveUsageGuard = resolveWorkflowUsageGuard(
    workflowProperties.usageGuard,
    globalSettings.defaultUsageGuard
  );

  // Active drawer page — kept in uiStore (and persisted) so it survives the
  // panel unmounting when it is shown as a closable drawer in narrow layouts.
  const activePage = knownDrawerPageOrDefault(
    useUiStore((s) => s.workflowPropertiesActivePage)
  );
  const setActivePage = useUiStore((s) => s.setWorkflowPropertiesActivePage);

  // Alt+H/M/R: show the page holding the targeted picker. The store has
  // already expanded the panel; the picker claims the request once mounted.
  usePickerShortcutRequest(WORKFLOW_PICKER_SHORTCUT_TARGETS, (request) => {
    setActivePage(WORKFLOW_PICKER_SHORTCUT_PAGES[request.target]);
  });

  // Session ID input state
  const [sessionIdInput, setSessionIdInput] = useState("");

  // Sync sessionIdInput with store changes
  useEffect(() => {
    const sessionId = workflowProperties.sessionId;
    setSessionIdInput(sessionId !== undefined ? String(sessionId) : "");
  }, [workflowProperties.sessionId]);

  // Single breakpoint for all three layout zones (body rows, tab labels, footer toggles)
  const [panelRef, isNarrow] = useElementNarrow<HTMLDivElement>(
    WORKFLOW_PANEL_BREAKPOINT
  );

  // Keeps whichever field the user is typing in visible after the mobile
  // keyboard shrinks this panel's scrollable body.
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  useScrollFocusedFieldIntoView(scrollBodyRef, isMobileMode);

  // Get current effective values
  const { harness: effectiveHarness, label: workflowPropsLabel } =
    useWorkflowPropertiesHarnessLabel();
  const effectiveModel = getEffectiveModel();
  const effectiveExecutionMode = getEffectiveExecutionMode();
  const effectiveReasoningEffort = getEffectiveReasoningEffort();
  const {
    value: worktreeEditorValue,
    effective: effectiveWorktree,
    presets: worktreePresetCatalog,
  } = getEffectiveWorktreeSelection();
  // INHERIT only inside an inline projection: the parent's checkout. A
  // dangling reference has no effective worktree and so no mode.
  const effectiveWorktreeMode =
    effectiveWorktree === undefined
      ? undefined
      : effectiveWorktree === false
        ? WORKTREE_MODE_SELECTIONS.NONE
        : effectiveWorktree === WORKTREE_MODE_SELECTIONS.INHERIT
          ? WORKTREE_MODE_SELECTIONS.INHERIT
          : effectiveWorktree.mode;
  // What the pickers offer besides the workflow's own presets. A file child's
  // root worktree resolves against its own file's map (which this panel cannot
  // write back to), so it offers no library presets; an inline projection's
  // root worktree copies library picks into the containing workflow's map.
  const { library: conditionLibrary, onManagePresets: manageConditionPresets } =
    useConditionPresetPicker();
  const worktreeLibrary = isFileFrame
    ? undefined
    : settingsWorktreeLibrary(globalSettings.worktreePresets);
  // A settings default that names a preset, resolved for comparing and seeding.
  const resolvedDefaultWorktree = resolvedGlobalWorktree(globalSettings);
  // A preset reference can become the settings default only when settings know
  // the same preset by that name (library or built-in), identical to the
  // catalog entry the reference resolves against here.
  const canSetWorktreeAsDefault =
    !isWorktreePresetReference(workflowProperties.worktree) ||
    canSaveWorktreeReferenceAsDefault(
      workflowProperties.worktree.use,
      worktreePresetCatalog,
      globalSettings.worktreePresets
    );
  // The settings default's preset, named on the root's Inherit entry. An
  // inline projection's Inherit is the parent's checkout, never a default.
  const worktreeInheritLabel =
    !isInlineProjection && isWorktreePresetReference(globalSettings.worktree)
      ? `Inherit (${globalSettings.worktree.use})`
      : undefined;
  const effectiveAgent = getEffectiveAgent();
  const effectiveSkills = getEffectiveSkills();
  const effectiveSecrets = getEffectiveSecrets();
  const effectiveResumeSession = getEffectiveResumeSession();
  const effectiveMcpServers = getEffectiveMcpServers();
  const effectiveHooks = getEffectiveHooks();
  const effectivePriorContext = getEffectivePriorContext();
  const effectiveAdditionalArgs = getEffectiveAdditionalArgs();
  const workflowSourcePath = activeWorkflow?.filePath ?? workflowFileName;
  const workflowIdentity = useMemo(
    () =>
      globalSettings.workspaceRoot && workflowSourcePath
        ? {
            workspaceRoot: globalSettings.workspaceRoot,
            workflowSourcePath,
          }
        : undefined,
    [globalSettings.workspaceRoot, workflowSourcePath]
  );
  const liveTrustedExternalRoots = useMemo(() => {
    const roots = globalSettings.externalFileRootsByScope;
    if (!roots) {
      return [];
    }
    const approvedWorkspaceRoots = roots.workspace
      .filter((entry) => entry.decision === TRUST_DECISIONS.ALLOW)
      .map((entry) => entry.path);
    const seen = new Set<string>();
    return [...roots.user, ...approvedWorkspaceRoots].filter((root) => {
      const key = root.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }, [globalSettings.externalFileRootsByScope]);

  const [trustedRootsMode, setTrustedRootsMode] = useState<TrustedRootsMode>(
    trustedRootsModeForValue(workflowProperties.trustedExternalRoots)
  );
  const [trustedRootsInput, setTrustedRootsInput] = useState<string[]>(
    workflowProperties.trustedExternalRoots ?? liveTrustedExternalRoots
  );

  useEffect(() => {
    const authoredRoots = workflowProperties.trustedExternalRoots;
    setTrustedRootsMode(trustedRootsModeForValue(authoredRoots));
    setTrustedRootsInput(authoredRoots ?? liveTrustedExternalRoots);
  }, [liveTrustedExternalRoots, workflowProperties.trustedExternalRoots]);

  const compatibility = useCompatibilityDiagnostics();
  const permissionDiagnostics = diagnosticsForPermissions(
    compatibility.diagnostics
  );
  const hookDiagnostics = diagnosticsForHookEvents(compatibility.diagnostics);
  const mcpDiagnostics = diagnosticsForMcpFiltering(compatibility.diagnostics);
  const sandboxSupport = sandboxSupportDiagnostic(compatibility.diagnostics);
  const reasoningEffortNotes = reasoningEffortDiagnostics(
    compatibility.diagnostics
  );
  const steps = useWorkflowStore((s) => s.steps);
  const finalStep = useWorkflowStore((s) => s.finalStep);
  const [presetsExpanded, setPresetsExpanded] = useState(false);
  const [expandedPresetName, setExpandedPresetName] = useState<string>();
  const [presetRevealNonce, setPresetRevealNonce] = useState(0);
  const presetReveal = useUiStore((s) => s.conditionPresetRevealRequest);
  useEffect(() => {
    if (!presetReveal) return;
    setActivePage(DRAWER_PAGES.DEFINITIONS);
    setPresetsExpanded(true);
    setExpandedPresetName(presetReveal.name);
    setPresetRevealNonce((nonce) => nonce + 1);
    window.requestAnimationFrame(() =>
      document.getElementById("settings-condition-presets")?.focus()
    );
    useUiStore.getState().clearConditionPresetRevealRequest();
  }, [presetReveal, setActivePage]);
  const [stepPresetsExpanded, setStepPresetsExpanded] = useState(false);
  // Built-in and library rows are previews of what could be copied in; the
  // workflow's own map is what agents can queue (decision 7).
  const ownStepPresets = workflowProperties.stepPresets ?? EMPTY_STEP_PRESETS;
  const stepPresetRows = buildPresetRows<StepPreset>(
    BUILT_IN_STEP_PRESETS,
    workflowProperties.stepPresets,
    globalSettings.stepPresets
  );
  const [worktreePresetsExpanded, setWorktreePresetsExpanded] = useState(false);
  const [expandedWorktreePresetName, setExpandedWorktreePresetName] =
    useState<string>();
  const [worktreePresetRevealNonce, setWorktreePresetRevealNonce] = useState(0);
  const worktreePresetReveal = useUiStore((s) => s.worktreePresetRevealRequest);
  useEffect(() => {
    if (!worktreePresetReveal) return;
    setActivePage(DRAWER_PAGES.DEFINITIONS);
    setWorktreePresetsExpanded(true);
    setExpandedWorktreePresetName(worktreePresetReveal.name);
    setWorktreePresetRevealNonce((nonce) => nonce + 1);
    window.requestAnimationFrame(() =>
      document
        .getElementById(
          worktreePresetReveal.name === undefined
            ? "settings-worktree-presets"
            : `worktree-presets-${worktreePresetReveal.name}-header`
        )
        ?.focus()
    );
    useUiStore.getState().clearWorktreePresetRevealRequest();
  }, [worktreePresetReveal, setActivePage]);
  // The section edits this level's own map. Its root `worktree` reference
  // resolves against that map only at the top level; in an inline projection
  // it resolves against the containing workflow's (decision 4), so it neither
  // counts here nor names the branch a lane conflicts with by reference.
  const worktreePresetUseCounts = countWorktreePresetReferences({
    worktree: isInlineProjection ? undefined : workflowProperties.worktree,
    steps,
    finalStep: finalStep ?? undefined,
  });
  // Built-in and library rows are previews of what could be copied in.
  const worktreePresetRows = buildPresetRows<WorktreePreset>(
    BUILT_IN_WORKTREE_PRESETS,
    workflowProperties.worktreePresets,
    globalSettings.worktreePresets
  );
  const presetRows = buildPresetRows(
    BUILT_IN_CONDITION_PRESETS,
    workflowProperties.conditions,
    globalSettings.conditionPresets
  );
  const presetUseCounts = countPresetReferences({
    steps,
    finalStep: finalStep ?? undefined,
    endCondition: workflowProperties.endCondition,
    preCondition: workflowProperties.preCondition,
    stepPresets: workflowProperties.stepPresets,
  });
  const singleStepProjection = useUiStore(
    (s) => s.inlineFrames[s.inlineFrames.length - 1]?.singleStep === true
  );
  const stepPresetUseCounts = countStepPresetReferences({
    steps: singleStepProjection ? [] : steps,
    finalStep: finalStep ?? undefined,
  });
  const stepPresetReferences = stepPresetReferenceNames({
    steps: singleStepProjection ? [] : steps,
    finalStep: finalStep ?? undefined,
  });
  // Rows the workflow defines that agents cannot use and nothing references.
  const unusedConditionNames = unusedHiddenPresetNames(
    workflowProperties.conditions ?? {},
    presetUseCounts
  );
  const unusedWorktreeNames = unusedHiddenPresetNames(
    workflowProperties.worktreePresets ?? {},
    worktreePresetUseCounts
  );
  const unusedStepPresetNames = unusedHiddenPresetNames(
    ownStepPresets,
    stepPresetUseCounts
  );
  const sandboxModeVisible = workflowSandboxModeVisible(
    resolveSandboxRequest(workflowProperties.sandbox, globalSettings.sandbox),
    workflowProperties.sandboxMode,
    [...steps, ...(finalStep ? [finalStep] : [])]
  );
  const allowedDiagnostics = diagnosticsForPermissionField(
    compatibility.diagnostics,
    "allowedTools"
  );
  const deniedDiagnostics = diagnosticsForPermissionField(
    compatibility.diagnostics,
    "deniedTools"
  );
  const modeDiagnostics = diagnosticsForPermissionField(
    compatibility.diagnostics,
    "mode"
  );
  const allowedAggregate = compatibility.capabilitySnapshot
    ? workflowPermissionDiagnostic(
        "allowedTools",
        compatibility.executionTargets,
        compatibility.capabilitySnapshot
      )
    : undefined;
  const deniedAggregate = compatibility.capabilitySnapshot
    ? workflowPermissionDiagnostic(
        "deniedTools",
        compatibility.executionTargets,
        compatibility.capabilitySnapshot
      )
    : undefined;
  const allowedFieldDiagnostics = allowedAggregate
    ? [allowedAggregate]
    : allowedDiagnostics;
  const deniedFieldDiagnostics = deniedAggregate
    ? [deniedAggregate]
    : deniedDiagnostics;
  const hasPermissionWarning = [
    ...modeDiagnostics,
    ...allowedFieldDiagnostics,
    ...deniedFieldDiagnostics,
  ].some(
    (diagnostic) =>
      diagnostic.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
  );

  // Local input state for Additional Args — committed on blur/Enter to avoid
  // flooding the undo stack with every keystroke.
  const [additionalArgsInput, setAdditionalArgsInput] = useState(
    effectiveAdditionalArgs
  );

  // Sync local state when the effective value changes externally (harness switch, reset all).
  useEffect(() => {
    setAdditionalArgsInput(effectiveAdditionalArgs);
  }, [effectiveAdditionalArgs]);

  // Preview of what auto-resume would do for a new step appended to the
  // queue, shown when the Session ID field is blank.
  const inlineSecretNames = useMemo(
    () => [
      ...new Set(
        [...steps, ...(finalStep ? [finalStep] : [])].flatMap((step) =>
          "prompt" in step
            ? parseSecretReferences(step.prompt).map(
                (reference) => reference.name
              )
            : []
        )
      ),
    ],
    [finalStep, steps]
  );
  const {
    options: secretOptions,
    selectedValues: resolvedSecretGrants,
    lockedValues: inlineSecretGrantNames,
    nonHideableValues: secretNames,
    unresolvedSecretNames,
    unresolvedSecretDiagnostics,
  } = useSecretGrantOptions({
    declaredSecrets: effectiveSecrets,
    inlineSecretNames,
  });
  const autoResumePreview = getAutoResumePreview(
    steps,
    steps.length,
    effectiveHarness
  );

  // Get models for current harness
  const currentHarnessModels = getModelsForHarness(effectiveHarness);
  const modelHiding = useModelDropdownHiding(
    effectiveHarness,
    currentHarnessModels
  );
  const modelWarn = modelWarning(
    workflowProperties.model,
    effectiveHarness,
    currentHarnessModels
  );
  const agentWarn = agentWarning(workflowProperties.agent, availableAgents);
  const skillsWarn = skillsWarning(workflowProperties.skills, availableSkills);

  // Check if workflow value differs from global setting
  const isDifferentFromGlobal = useCallback(
    (property: keyof WorkflowProperties) => {
      const workflowValue = workflowProperties[property];
      const globalValue =
        globalSettings[property as keyof typeof globalSettings];
      if (workflowValue === undefined) return false;
      // A `{{name}}` in a typed field resolves per run and the settings
      // schema rejects it, so it is never offered as a default.
      if (holdsValueFieldPlaceholder(property, workflowValue)) return false;
      // Inside an inline workflow the baseline is what the key inherits, not
      // the settings default. A key no ancestor supplies falls through to
      // settings below; an omitted worktree means the parent's checkout, which
      // any explicit worktree differs from.
      if (inheritedLayer) {
        if (property === PROMPT_PROPERTIES.WORKTREE) return true;
        const inherited = inheritedLayer[property as InlineInheritableKey];
        if (inherited) {
          return (
            JSON.stringify(workflowValue) !== JSON.stringify(inherited.value)
          );
        }
      }
      if (property === PROMPT_PROPERTIES.WORKTREE) {
        const normalize = (
          value: WorktreeConfig | undefined,
          presets?: Readonly<WorktreePresets>
        ) => {
          // A reference compares by the preset it resolves to.
          const config = toWorktreeObjectConfig(value, presets);
          if (config === false) return false;
          return {
            mode: config.mode,
            ...(config.mode === WORKTREE_MODES.NAMED && config.directory?.trim()
              ? { directory: config.directory.trim() }
              : {}),
            branch: "branch" in config ? (config.branch ?? "") : "",
            base: config.base ?? "",
            setup: config.setup ?? "",
            keep: "keep" in config ? (config.keep ?? false) : false,
            merge: "merge" in config ? (config.merge ?? false) : false,
          };
        };
        return (
          JSON.stringify(
            normalize(workflowProperties.worktree, worktreePresetCatalog)
          ) !==
          JSON.stringify(normalize(resolvedGlobalWorktree(globalSettings)))
        );
      }
      if (property === PROMPT_PROPERTIES.USAGE_GUARD) {
        // null and undefined both mean "off"; resumeAtReset defaults to true.
        const normalize = (v: WorkflowUsageGuard | null | undefined) =>
          v == null
            ? null
            : {
                pauseAtPercentUsed: v.pauseAtPercentUsed,
                resumeAtReset: v.resumeAtReset !== false,
                fallbackHarnesses: v.fallbackHarnesses ?? [],
              };
        return (
          JSON.stringify(normalize(workflowProperties.usageGuard)) !==
          JSON.stringify(normalize(globalSettings.defaultUsageGuard))
        );
      }
      if (!isExecutionPropertyKey(property)) {
        return workflowValue !== globalValue;
      }
      if (property === PROMPT_PROPERTIES.MODEL) {
        // Compare against the global default for the effective harness, not the
        // global harness default — they differ when a non-default harness is selected
        return (
          workflowValue !==
          globalSettings.harnessDefaultModels[effectiveHarness]
        );
      }
      if (property === PROMPT_PROPERTIES.REASONING_EFFORT) {
        // Per harness, like the model; an unset harness entry is None (null).
        return (
          workflowValue !==
          (globalSettings.harnessDefaultReasoningEfforts[effectiveHarness] ??
            null)
        );
      }
      if (property === PROMPT_PROPERTIES.ADDITIONAL_ARGS) {
        // Compare against the harness-specific default, treating empty string,
        // null, and undefined as equivalent — all mean "no args"
        const harnessDefault =
          globalSettings.harnessDefaultAdditionalArgs[effectiveHarness] ?? "";
        return (workflowValue || "") !== (harnessDefault || "");
      }
      if (property === PROMPT_PROPERTIES.AGENT) {
        // Persisted workflow agent uses null for "None" (see normalizeAgentSelection
        // in WorkflowStepSanitizer), while the global default uses "" — treat both
        // as equivalent so the button hides when the workflow matches the default.
        return (workflowValue || "") !== (globalSettings.agent || "");
      }
      // Array comparison for skills — compare against global default skills
      if (property === PROMPT_PROPERTIES.SKILLS) {
        return (
          JSON.stringify(workflowValue) !==
          JSON.stringify(globalSettings.skills ?? [])
        );
      }
      // Secret grants use the same replace-not-merge array semantics as skills.
      if (property === PROMPT_PROPERTIES.SECRETS) {
        return (
          JSON.stringify(workflowValue ?? []) !==
          JSON.stringify(globalSettings.secrets ?? [])
        );
      }
      // JSON comparison for priorContext — value can be a string or number[]
      if (property === PROMPT_PROPERTIES.PRIOR_CONTEXT) {
        return (
          JSON.stringify(workflowValue) !==
          JSON.stringify(globalSettings.priorContext)
        );
      }
      // Deep comparison for mcpServers — null and [] are both "no servers" and
      // must not trigger the "Set as Default" button when the global is also empty.
      if (property === PROMPT_PROPERTIES.MCP_SERVERS) {
        const normalize = (v: unknown) => (Array.isArray(v) ? v : []);
        return (
          JSON.stringify(normalize(workflowValue)) !==
          JSON.stringify(normalize(globalSettings.mcpServers))
        );
      }
      // Deep comparison for hooks
      if (property === PROMPT_PROPERTIES.HOOKS) {
        const normalize = (v: unknown) => (Array.isArray(v) ? v : []);
        return (
          JSON.stringify(normalize(workflowValue)) !==
          JSON.stringify(normalize(globalSettings.hooks))
        );
      }
      // Deep comparison for endCondition — null/undefined both mean "no condition"
      if (property === PROMPT_PROPERTIES.END_CONDITION) {
        const normalize = (v: unknown) => (v == null ? null : v);
        return (
          JSON.stringify(normalize(workflowValue)) !==
          JSON.stringify(
            normalize(
              globalSettings.defaultEndConditionSetting ??
                globalSettings.defaultEndCondition
            )
          )
        );
      }
      // Deep comparison for preCondition — null/undefined both mean "no condition"
      if (property === PROMPT_PROPERTIES.PRE_CONDITION) {
        const normalize = (v: unknown) => (v == null ? null : v);
        return (
          JSON.stringify(normalize(workflowValue)) !==
          JSON.stringify(
            normalize(
              globalSettings.defaultPreConditionSetting ??
                globalSettings.defaultPreCondition
            )
          )
        );
      }
      // Deep comparison for errorBehavior — null/undefined both fall back to
      // the default stopWorkflow policy, so they're equivalent to an explicit
      // { onError: CONDITION_ACTIONS.STOP_WORKFLOW } for this comparison.
      if (property === PROMPT_PROPERTIES.ERROR_BEHAVIOR) {
        const normalize = (v: unknown) =>
          v ?? { onError: CONDITION_ACTIONS.STOP_WORKFLOW };
        return (
          JSON.stringify(normalize(workflowValue)) !==
          JSON.stringify(normalize(globalSettings.defaultErrorBehavior))
        );
      }
      // Deep comparison for toolPermissions — normalize null/undefined/none
      // to a canonical form so the button hides when values match the global defaults.
      if (property === PROMPT_PROPERTIES.TOOL_PERMISSIONS) {
        const wv = workflowValue as WorkflowProperties["toolPermissions"];
        const gv = globalSettings.toolPermissions;
        // null/undefined/none all mean "no override" — compare as empty
        const normalizePerms = (
          v:
            | WorkflowProperties["toolPermissions"]
            | GlobalSettings["toolPermissions"]
        ) => {
          if (
            v === null ||
            v === undefined ||
            v.mode === PERMISSION_MODES.NONE
          ) {
            return {
              mode: PERMISSION_MODES.NONE,
              allowedTools: [] as string[],
              deniedTools: [] as string[],
            };
          }
          return {
            mode: v.mode ?? PERMISSION_MODES.ALLOW_ALL,
            allowedTools: v.allowedTools ?? [],
            deniedTools: v.deniedTools ?? [],
          };
        };
        return (
          JSON.stringify(normalizePerms(wv)) !==
          JSON.stringify(normalizePerms(gv))
        );
      }
      return workflowValue !== globalValue;
    },
    [
      workflowProperties,
      globalSettings,
      effectiveHarness,
      inheritedLayer,
      worktreePresetCatalog,
    ]
  );

  const postWorkflowPropertiesUpdate = useCallback(
    (
      updates: Partial<WorkflowProperties>,
      containingPresets?: PresetsPatch
    ) => {
      const settingsStore = useSettingsStore.getState();

      for (const [property, value] of Object.entries(updates)) {
        settingsStore.updateWorkflowProperty(
          property as keyof WorkflowProperties,
          value as WorkflowProperties[keyof WorkflowProperties]
        );
      }

      if (
        containingPresets?.worktreePresets &&
        settingsStore.inheritedWorkflowProperties
      ) {
        settingsStore.setInheritedWorkflowProperties(
          settingsStore.inheritedWorkflowProperties,
          {
            ...settingsStore.containingWorktreePresets,
            ...containingPresets.worktreePresets,
          }
        );
      }

      // Joined settings writes record the authored inverse from the host.
      if (!isEditableRunModeFrame) {
        useWorkflowStore
          .getState()
          .setUndoWorkflowProperties(
            useSettingsStore.getState().workflowProperties,
            containingPresets?.worktreePresets
              ? useSettingsStore.getState().containingWorktreePresets
              : undefined
          );
      }

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
        properties: updates,
        // JSON drops `undefined` members, so a patch that only clears
        // properties would arrive empty and be skipped outright — which is how
        // moving Trusted External Roots back to "Inherit" used to persist
        // nothing at all.
        clearedProperties: clearedWorkflowPropertyKeys(updates),
        ...(containingPresets ?? {}),
      });
    },
    [isEditableRunModeFrame, vscode]
  );

  const syncWorkflowPropertiesForUndo = useCallback(() => {
    if (isEditableRunModeFrame) return;
    useWorkflowStore
      .getState()
      .setUndoWorkflowProperties(
        useSettingsStore.getState().workflowProperties
      );
  }, [isEditableRunModeFrame]);

  // ============================================================================
  // HANDLERS
  // ============================================================================

  const handleHarnessChange = useCallback(
    (harness: string) => {
      const settingsStore = useSettingsStore.getState();

      // Update model dropdown options for new harness (like old implementation)
      // Get models for the new harness
      const newHarnessModels = getModelsForHarness(harness as any);
      const updates: Partial<WorkflowProperties> = { harness };

      // Always update model to the global default for the new harness
      const defaultModel = defaultModelForHarness(
        harness,
        settingsStore.globalSettings.harnessDefaultModels,
        newHarnessModels
      );
      if (defaultModel !== undefined) {
        updates.model = defaultModel;
      }

      // Reasoning Effort is harness-scoped like the model: take the new harness's
      // default (null is None), written so an inline child doesn't keep the
      // parent's level for another harness.
      updates.reasoningEffort =
        settingsStore.globalSettings.harnessDefaultReasoningEfforts[harness] ??
        null;

      // Always update additionalArgs to the global default for the new harness.
      // Use the empty string directly (not undefined) so JSON serialization
      // preserves the value and the extension receives the clear instruction.
      const globalDefaultAdditionalArgs =
        settingsStore.globalSettings.harnessDefaultAdditionalArgs[harness] ??
        "";
      updates.additionalArgs = globalDefaultAdditionalArgs;

      postWorkflowPropertiesUpdate(updates);
    },
    [getModelsForHarness, postWorkflowPropertiesUpdate]
  );

  const handleModelChange = useCallback(
    (model: string) => {
      // Optimistic update
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(PROMPT_PROPERTIES.MODEL, model);
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.MODEL,
        value: model,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleExecutionModeChange = useCallback(
    (executionMode: string) => {
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.EXECUTION_MODE,
        executionMode as WorkflowProperties["executionMode"]
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.EXECUTION_MODE,
        value: executionMode,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleWorktreeChange = useCallback(
    (next: WorktreeConfig | undefined, change: WorktreeConfigChange) => {
      // Only an inline workflow's selector, or the root's while the settings
      // default names a preset, has an inherit option. Choosing it clears the
      // key rather than writing a value.
      if (next === undefined) {
        postWorkflowPropertiesUpdate({ worktree: undefined });
        return;
      }
      const value = next ?? false;
      if (change === WORKTREE_CONFIG_CHANGES.MODE) {
        // A library or built-in pick is copied into the map the reference
        // resolves against in the same write (decision 2), keeping its `mcp`:
        // the workflow's own map at the top level, or the containing workflow's
        // map for an inline projection.
        const copy = isWorktreePresetReference(value)
          ? presetToCopyIn(value.use, worktreePresetCatalog, worktreeLibrary)
          : undefined;
        if (isInlineProjection) {
          postWorkflowPropertiesUpdate(
            { worktree: value },
            isWorktreePresetReference(value) && copy
              ? { worktreePresets: { [value.use]: structuredClone(copy) } }
              : undefined
          );
        } else {
          postWorkflowPropertiesUpdate({
            worktree: value,
            ...(isWorktreePresetReference(value) && copy
              ? {
                  worktreePresets: {
                    ...workflowProperties.worktreePresets,
                    [value.use]: structuredClone(copy),
                  },
                }
              : {}),
          });
        }
        return;
      }
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(PROMPT_PROPERTIES.WORKTREE, value);
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.WORKTREE,
        value,
      });
    },
    [
      isInlineProjection,
      postWorkflowPropertiesUpdate,
      syncWorkflowPropertiesForUndo,
      vscode,
      workflowProperties.worktreePresets,
      worktreeLibrary,
      worktreePresetCatalog,
    ]
  );

  const handleTrustedRootsModeChange = useCallback(
    (mode: string) => {
      if (mode === TRUSTED_ROOTS_MODES.INHERIT) {
        setTrustedRootsMode(TRUSTED_ROOTS_MODES.INHERIT);
        setTrustedRootsInput(liveTrustedExternalRoots);
        postWorkflowPropertiesUpdate({
          trustedExternalRoots: undefined,
        });
        return;
      }

      if (mode === TRUSTED_ROOTS_MODES.NONE) {
        setTrustedRootsMode(TRUSTED_ROOTS_MODES.NONE);
        setTrustedRootsInput([]);
        postWorkflowPropertiesUpdate({ trustedExternalRoots: null });
        return;
      }

      const seededRoots =
        workflowProperties.trustedExternalRoots ?? liveTrustedExternalRoots;
      setTrustedRootsMode(TRUSTED_ROOTS_MODES.CUSTOM);
      setTrustedRootsInput(seededRoots);
      postWorkflowPropertiesUpdate({ trustedExternalRoots: seededRoots });
    },
    [
      liveTrustedExternalRoots,
      postWorkflowPropertiesUpdate,
      workflowProperties.trustedExternalRoots,
    ]
  );

  const handleTrustedRootAdd = useCallback(
    (root: string) => {
      const nextRoots = [...new Set([...trustedRootsInput, root])];
      setTrustedRootsInput(nextRoots);
      postWorkflowPropertiesUpdate({ trustedExternalRoots: nextRoots });
    },
    [postWorkflowPropertiesUpdate, trustedRootsInput]
  );

  const handleTrustedRootRemove = useCallback(
    (root: string) => {
      const nextRoots = trustedRootsInput.filter((entry) => entry !== root);
      setTrustedRootsInput(nextRoots);
      postWorkflowPropertiesUpdate({ trustedExternalRoots: nextRoots });
    },
    [postWorkflowPropertiesUpdate, trustedRootsInput]
  );

  const handleBrowseTrustedRoot = useCallback(() => {
    vscode.postMessage({
      type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
      scope: SETTING_SCOPES.WORKSPACE,
      workflowIdentity,
    });
  }, [vscode, workflowIdentity]);

  const handleAgentChange = useCallback(
    (agent: string) => {
      // Optimistic update — store raw value (including "" for explicit "None")
      // so that getEffectiveAgent() can distinguish "no override" (undefined)
      // from "explicitly set to None" (""), which allows clearing a global default.
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(PROMPT_PROPERTIES.AGENT, agent);
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.AGENT,
        value: agent,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleSkillsChange = useCallback(
    (skills: string[]) => {
      // Optimistic update — store raw array (including [] for explicit "None")
      // so that getEffectiveSkills() can distinguish "no override" (undefined)
      // from "explicitly cleared" ([]), which allows clearing a global default.
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(PROMPT_PROPERTIES.SKILLS, skills);
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.SKILLS,
        value: skills,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleVarsChange = useCallback(
    (vars: Record<string, string>) => commitWorkflowVars(vscode, vars),
    [vscode]
  );

  const handleSecretsChange = useCallback(
    (secrets: string[]) => {
      // Inline !NAME references are authoritative and are represented as
      // locked selections, but remain prompt text rather than declarations.
      const explicitSecrets = filterExplicitSecretGrants(
        secrets,
        inlineSecretNames
      );
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.SECRETS,
        explicitSecrets
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.SECRETS,
        value: explicitSecrets,
      });
    },
    [inlineSecretNames, syncWorkflowPropertiesForUndo, vscode]
  );

  const handleResumeSessionChange = useCallback(
    (v: string) => {
      if (v === SESSION_ID_SENTINELS.FINAL_STEP) {
        setSessionIdInput(SESSION_ID_SENTINELS.FINAL_STEP);
        postWorkflowPropertiesUpdate({
          resumeSession: true,
          sessionId: SESSION_ID_SENTINELS.FINAL_STEP,
        });
        return;
      }
      const checked = v === RESUME_SESSION_SELECTIONS.YES;
      const updates: Partial<WorkflowProperties> = { resumeSession: checked };
      // Clear session ID when disabling or when switching away from Final Step Session.
      // Use "" instead of undefined so the value survives JSON serialization and the
      // extension receives the clear instruction (undefined is stripped by JSON.stringify).
      if (
        !checked ||
        workflowProperties.sessionId === SESSION_ID_SENTINELS.FINAL_STEP
      ) {
        setSessionIdInput("");
        updates.sessionId = "";
      }
      postWorkflowPropertiesUpdate(updates);
    },
    [postWorkflowPropertiesUpdate, workflowProperties.sessionId]
  );

  const handleSessionIdChange = useCallback(
    (value: string) => {
      setSessionIdInput(value);
      // Parse as number if valid integer, otherwise keep as string
      const parsedValue = /^\d+$/.test(value.trim())
        ? parseInt(value.trim(), 10)
        : value.trim() || undefined;

      // Optimistic update
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.SESSION_ID,
        parsedValue
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.SESSION_ID,
        value: parsedValue,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleMcpServersChange = useCallback(
    (newValue: McpServersValue) => {
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.MCP_SERVERS,
        newValue as WorkflowProperties["mcpServers"]
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.MCP_SERVERS,
        value: newValue,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleHooksChange = useCallback(
    (newValue: UserHookConfig[] | null | undefined) => {
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(PROMPT_PROPERTIES.HOOKS, newValue);
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.HOOKS,
        value: newValue,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleToolPermissionsChange = useCallback(
    (value: WorkflowProperties["toolPermissions"]) => {
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.TOOL_PERMISSIONS,
        value
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.TOOL_PERMISSIONS,
        value: value,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleAdditionalArgsChange = useCallback(
    (value: string) => {
      const settingsStore = useSettingsStore.getState();
      // Store the empty string explicitly (not undefined) so the extension
      // receives the update and "Set as Default" can appear when the field
      // is cleared while a non-empty VS Code default exists.
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.ADDITIONAL_ARGS,
        value
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.ADDITIONAL_ARGS,
        value: value,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handlePriorContextChange = useCallback(
    (value: PriorContext | undefined) => {
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.PRIOR_CONTEXT,
        value
      );
      syncWorkflowPropertiesForUndo();

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.PRIOR_CONTEXT,
        value: value,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handlePriorContextDetailChange = useCallback(
    (value: PriorContextDetail | undefined) => {
      const settingsStore = useSettingsStore.getState();
      settingsStore.updateWorkflowProperty(
        PROMPT_PROPERTIES.PRIOR_CONTEXT_DETAIL,
        value
      );
      syncWorkflowPropertiesForUndo();
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.PRIOR_CONTEXT_DETAIL,
        value,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const updateCondition = useCallback(
    (
      key: "endCondition" | "preCondition",
      value:
        WorkflowProperties["endCondition"] | WorkflowProperties["preCondition"]
    ) => {
      useSettingsStore.getState().updateWorkflowProperty(key, value);
      syncWorkflowPropertiesForUndo();
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: key,
        value,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const changeConditionSource =
    (key: "endCondition" | "preCondition") => (source: ConditionSource) => {
      if (source.kind === CONDITION_SOURCE_KINDS.NONE)
        updateCondition(key, null);
      if (source.kind === CONDITION_SOURCE_KINDS.PRESET) {
        // A library or built-in pick is copied into the workflow's own map in
        // the same write as the reference (decision 2), keeping its `mcp`.
        const copy = presetToCopyIn(
          source.name,
          workflowProperties.conditions,
          conditionLibrary
        );
        if (copy) {
          postWorkflowPropertiesUpdate({
            [key]: { use: source.name },
            conditions: {
              ...workflowProperties.conditions,
              [source.name]: structuredClone(copy),
            },
          });
        } else {
          updateCondition(key, { use: source.name });
        }
      }
      if (source.kind === CONDITION_SOURCE_KINDS.CUSTOM) {
        const settings = useSettingsStore.getState().globalSettings;
        updateCondition(
          key,
          key === PROMPT_PROPERTIES.END_CONDITION
            ? (settings.defaultEndCondition ?? { script: "" })
            : (settings.defaultPreCondition ?? {
                script: "",
                onFail: CONDITION_ACTIONS.SKIP_PROMPT,
              })
        );
      }
    };
  const preConditionSource = conditionSourceOf(effectivePreCondition ?? null);
  const endConditionSource = conditionSourceOf(effectiveEndCondition ?? null);
  // A preset can become the settings default only when settings know the same
  // preset by that name (a workflow-only or edited copy would change meaning).
  const canSetConditionAsDefault = (source: ConditionSource) =>
    source.kind === CONDITION_SOURCE_KINDS.CUSTOM ||
    (source.kind === CONDITION_SOURCE_KINDS.PRESET &&
      canSaveReferenceAsDefault(
        source.name,
        workflowProperties.conditions,
        globalSettings.conditionPresets
      ));

  const handleErrorBehaviorChange = useCallback(
    (updated: ErrorBehavior) => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty(
          PROMPT_PROPERTIES.ERROR_BEHAVIOR,
          updated as WorkflowProperties["errorBehavior"]
        );
      syncWorkflowPropertiesForUndo();
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.ERROR_BEHAVIOR,
        value: updated,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleMaxStepsChange = useCallback(
    (value: number | undefined) => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty(PROMPT_PROPERTIES.MAX_STEPS, value);
      syncWorkflowPropertiesForUndo();
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: PROMPT_PROPERTIES.MAX_STEPS,
        value,
      });
    },
    [syncWorkflowPropertiesForUndo, vscode]
  );

  const handleUsageGuardToggle = useCallback(
    (enabled: boolean) => {
      const settingsDefault =
        useSettingsStore.getState().globalSettings.defaultUsageGuard;
      postWorkflowPropertiesUpdate({
        usageGuard: enabled
          ? initialUsageGuard(settingsDefault)
          : // null turns off a settings default; with none, clearing the key
            // keeps the workflow file free of an explicit "off".
            settingsDefault
            ? null
            : undefined,
      });
    },
    [postWorkflowPropertiesUpdate]
  );

  const handleSetAsDefault = useCallback(
    (property: string, value: unknown, harness?: string) => {
      vscode.postMessage({
        type: MESSAGE_TYPES.SET_AS_DEFAULT,
        property,
        value,
        harness:
          harness ??
          (property === PROMPT_PROPERTIES.MODEL ||
          property === PROMPT_PROPERTIES.REASONING_EFFORT
            ? effectiveHarness
            : undefined),
      });
    },
    [vscode, effectiveHarness]
  );

  const tabOverrides = usePropertiesTabOverrides(
    workflowProperties,
    globalSettings,
    undefined,
    hasPermissionWarning,
    hookDiagnostics.length > 0,
    mcpDiagnostics.length > 0
  );

  const handleResetAllToDefault = useCallback(() => {
    const seeded = isInlineProjection
      ? {}
      : seedPresets(
          BUILT_IN_CONDITION_PRESETS,
          globalSettings.conditionPresets,
          globalSettings.defaultConditions
        ).presets;
    const seededWorktreePresets = isInlineProjection
      ? {}
      : seedPresets<WorktreePreset>(
          BUILT_IN_WORKTREE_PRESETS,
          globalSettings.worktreePresets,
          globalSettings.defaultWorktreePresets
        ).presets;
    const resetWorktreePresetMap = resetPresets(
      workflowProperties.worktreePresets,
      seededWorktreePresets,
      worktreePresetUseCounts
    );
    const worktreePresets =
      Object.keys(resetWorktreePresetMap).length === 0 &&
      workflowProperties.worktreePresets === undefined
        ? undefined
        : resetWorktreePresetMap;
    const resetConditions = resetPresets(
      workflowProperties.conditions,
      seeded,
      presetUseCounts
    );
    const conditions =
      Object.keys(resetConditions).length === 0 &&
      workflowProperties.conditions === undefined
        ? undefined
        : resetConditions;
    if (isInlineProjection) {
      // Clear inline overrides so they inherit, retaining referenced presets
      // in the inline workflow's own scope.
      setSessionIdInput("");
      postWorkflowPropertiesUpdate({
        ...Object.fromEntries(
          WORKFLOW_PROPERTY_KEYS.filter(
            (key) =>
              !isRunModeFrame ||
              (key !== PROMPT_PROPERTIES.WORKTREE &&
                (key !== PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS ||
                  !isFileFrame))
          ).map((key) => [key, undefined])
        ),
        conditions,
        worktreePresets,
      } as Partial<WorkflowProperties>);
      return;
    }
    const globalHarness = globalSettings.harness as string;
    // `satisfies` keeps this an inventory of every WorkflowProperties key, so
    // a new workflow property cannot be left out of the reset.
    const resetValues = {
      maxSteps: undefined,
      usageGuard: undefined,
      harness: globalHarness,
      model: globalSettings.harnessDefaultModels[globalHarness],
      agent: globalSettings.agent,
      skills: globalSettings.skills ?? [],
      secrets: globalSettings.secrets ?? [],
      vars: undefined,
      additionalArgs:
        globalSettings.harnessDefaultAdditionalArgs[globalHarness] ?? "",
      executionMode: globalSettings.executionMode,
      resumeSession: globalSettings.resumeSession,
      sessionId: "",
      priorContext:
        globalSettings.priorContext as WorkflowProperties["priorContext"],
      priorContextDetail: undefined,
      mcpServers: globalSettings.mcpServers as WorkflowProperties["mcpServers"],
      toolPermissions:
        globalSettings.toolPermissions as WorkflowProperties["toolPermissions"],
      hooks: globalSettings.hooks as WorkflowProperties["hooks"],
      errorBehavior:
        globalSettings.defaultErrorBehavior as WorkflowProperties["errorBehavior"],
      endCondition:
        globalSettings.defaultEndCondition as WorkflowProperties["endCondition"],
      preCondition:
        globalSettings.defaultPreCondition as WorkflowProperties["preCondition"],
      sandbox: undefined,
      sandboxMode: undefined,
      reasoningEffort: undefined,
      worktree: globalSettings.worktree,
      trustedExternalRoots: undefined,
      conditions,
      worktreePresets,
    } satisfies Record<keyof EditableWorkflowProperties, unknown>;
    setSessionIdInput("");
    // Step presets ride the same properties update (one write, one undo
    // entry). The reset keeps every preset a linked step still refers to, as
    // for conditions. Left out entirely when the map is already as seeded.
    const resetStepPresets = resetPresets(
      ownStepPresets,
      seedPresets<StepPreset>(
        BUILT_IN_STEP_PRESETS,
        globalSettings.stepPresets,
        globalSettings.defaultStepPresets
      ).presets,
      stepPresetUseCounts
    );
    const stepPresetsChanged =
      JSON.stringify(ownStepPresets) !== JSON.stringify(resetStepPresets);
    postWorkflowPropertiesUpdate({
      ...resetValues,
      ...(stepPresetsChanged
        ? {
            stepPresets:
              Object.keys(resetStepPresets).length === 0
                ? undefined
                : resetStepPresets,
          }
        : {}),
    });
  }, [
    ownStepPresets,
    stepPresetUseCounts,
    globalSettings,
    isInlineProjection,
    isFileFrame,
    isRunModeFrame,
    postWorkflowPropertiesUpdate,
    presetUseCounts,
    worktreePresetUseCounts,
    workflowProperties.conditions,
    workflowProperties.worktreePresets,
  ]);

  // Permissions page derived values
  const toolPerms = workflowProperties.toolPermissions;
  const permMode =
    toolPerms === null
      ? PERMISSION_MODES.NONE
      : (toolPerms?.mode ??
        globalSettings.toolPermissions.mode ??
        PERMISSION_MODES.ALLOW_ALL);
  const effectiveErrorBehavior = workflowProperties.errorBehavior ??
    globalSettings.defaultErrorBehavior ?? {
      onError: CONDITION_ACTIONS.STOP_WORKFLOW,
    };
  // Fall back to global settings when workflow doesn't have lists yet
  const effectiveAllowedTools =
    toolPerms?.allowedTools ?? globalSettings.toolPermissions.allowedTools;
  const effectiveDeniedTools =
    toolPerms?.deniedTools ?? globalSettings.toolPermissions.deniedTools;
  const inheritedHeadlessApprovalPolicy =
    globalSettings.toolPermissions.headlessApprovals ??
    HEADLESS_APPROVAL_POLICIES.DENY;
  const effectiveHeadlessApprovalPolicy =
    toolPerms?.headlessApprovals ?? inheritedHeadlessApprovalPolicy;
  const effectiveHeadlessApprovalTimeoutSec =
    toolPerms?.headlessApprovalTimeoutSec ??
    globalSettings.toolPermissions.headlessApprovalTimeoutSec ??
    HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC;

  // PermissionListEditor echoes lossless text on every edit so CodeMirror can
  // keep blank lines/cursor state intact. Keep that draft local and persist the
  // cleaned list only from its blur callback.
  const [allowedToolsInput, setAllowedToolsInput] = useState<string[]>(
    () => effectiveAllowedTools ?? []
  );
  const [deniedToolsInput, setDeniedToolsInput] = useState<string[]>(
    () => effectiveDeniedTools ?? []
  );
  const [headlessApprovalTimeoutInput, setHeadlessApprovalTimeoutInput] =
    useState(String(effectiveHeadlessApprovalTimeoutSec));

  useEffect(() => {
    setAllowedToolsInput(effectiveAllowedTools ?? []);
  }, [effectiveAllowedTools]);

  useEffect(() => {
    setDeniedToolsInput(effectiveDeniedTools ?? []);
  }, [effectiveDeniedTools]);

  useEffect(() => {
    setHeadlessApprovalTimeoutInput(
      String(effectiveHeadlessApprovalTimeoutSec)
    );
  }, [effectiveHeadlessApprovalTimeoutSec]);

  // ============================================================================
  // RENDER
  // ============================================================================

  // In mobile mode, disable all collapse interactions — the panel is a
  // full-screen overlay and has its own close button.
  const reviewCompatibility = useCallback(() => {
    setActivePage(DRAWER_PAGES.PERMISSIONS);
    window.requestAnimationFrame(() => {
      const firstProperty = firstCompatibilityProperty(permissionDiagnostics);
      document.getElementById(firstProperty)?.focus();
    });
  }, [permissionDiagnostics, setActivePage]);

  // Ctrl+click on a prompt's `{{name}}` (or its "add to vars" quick fix) asks
  // for that variable's row. Wait until the panel is actually showing, switch
  // to the page that holds Variables, then focus the row's value once the
  // page (and any just-added row) has rendered.
  const workflowVariableRevealRequest = useUiStore(
    (state) => state.workflowVariableRevealRequest
  );
  useEffect(() => {
    if (!workflowVariableRevealRequest) return;
    if (settingsCollapsed && !isMobileMode) return;
    setActivePage(DRAWER_PAGES.DEFINITIONS);
    // Clear inside the frame: clearing now would re-run this effect, whose
    // cleanup cancels the frame before it focuses anything.
    const frame = window.requestAnimationFrame(() => {
      useUiStore.getState().clearWorkflowVariableRevealRequest();
      // focus() also scrolls the row into view.
      findKeyValueRowValueInput(
        document.getElementById(WORKFLOW_VARS_EDITOR_ID),
        workflowVariableRevealRequest.name
      )?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    workflowVariableRevealRequest,
    settingsCollapsed,
    isMobileMode,
    setActivePage,
  ]);

  function handleToggle() {
    if (isMobileMode) return;
    triggerPanelAnimation();
    toggleSettingsCollapse();
  }
  const collapseTap = useTouchTap(handleToggle);

  if (settingsCollapsed && !isMobileMode) {
    return (
      <PanelBar
        orientation={panelBarOrientation}
        icon="settings"
        title="Workflow Properties"
        onClick={handleToggle}
        shortcutTarget={PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES}
        extraIcon={
          <HarnessIcon harnessId={effectiveHarness} size={16} className="" />
        }
        extraIconLabel={workflowPropsLabel}
      />
    );
  }

  const sectionHeaderContent = (
    <>
      {!isMobileMode && (
        <Icon
          name="chevron-right"
          className="text-xs rotate-90 transition-transform duration-150"
        />
      )}
      <Icon name="settings" className="text-sm" />
      <span className="ml-0.5 min-w-0 truncate whitespace-nowrap text-xs font-semibold uppercase tracking-wide">
        Workflow Properties
      </span>
    </>
  );

  return (
    <div
      ref={panelRef}
      role="region"
      aria-label="Workflow Properties"
      className="cy-touch-text flex flex-col h-full bg-sidebar-bg overflow-x-hidden cy-no-select"
    >
      {/* Section Header — clickable to collapse in desktop mode; non-interactive in mobile */}
      <div
        className={`cy-panel-header justify-between px-2${isMobileMode ? "" : " cursor-pointer select-none"}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 text-description-fg hover:text-foreground transition-colors">
          {isMobileMode ? (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              {sectionHeaderContent}
            </div>
          ) : (
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1 border-none bg-transparent p-0 text-left text-description-fg transition-colors hover:text-foreground"
              {...collapseTap}
              aria-label="Collapse workflow properties"
              title={withPanelShortcutHint(
                "Collapse workflow properties",
                PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES
              )}
            >
              {sectionHeaderContent}
            </button>
          )}
          {!readOnly && (
            <HeaderResetAllButton
              label="Reset all to defaults"
              onClick={(e) => {
                e.stopPropagation();
                handleResetAllToDefault();
              }}
            />
          )}
        </div>
        {onRequestClose && (
          <ExitButton
            className="ml-2"
            onClick={(e) => {
              e.stopPropagation();
              onRequestClose();
            }}
            title="Close workflow properties"
            aria-label="Close workflow properties"
          />
        )}
      </div>

      {/* Body - Scrollable (pointer-events disabled in CLI watch mode) */}
      <div
        ref={scrollBodyRef}
        inert={readOnly || undefined}
        className={`flex-1 overflow-y-auto${activePage === DRAWER_PAGES.MCP ? " flex flex-col" : ""}${readOnly ? " pointer-events-none opacity-60 select-none" : ""}`}
      >
        <PageTitle
          title={drawerPageTitle(activePage)}
          level={4}
          className="mx-4 mt-2"
          tooltip={
            activePage === DRAWER_PAGES.MCP
              ? schemaFieldTitle(
                  drawerPageTitle(activePage),
                  "mcpServers",
                  "MCP servers to attach to the harness for this workflow. Include ctrlyoke to let the harness append steps (a dynamic workflow). Add custom McpServerConfig entries for additional MCP servers. Set to None to explicitly disable MCP injection."
                )
              : activePage === DRAWER_PAGES.HOOKS
                ? schemaFieldTitle(
                    drawerPageTitle(activePage),
                    "hooks",
                    "User-defined hooks to run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness."
                  )
                : undefined
          }
          actions={
            activePage === DRAWER_PAGES.MCP ? (
              <SetAsDefaultButton
                property={PROMPT_PROPERTIES.MCP_SERVERS}
                show={isDifferentFromGlobal(PROMPT_PROPERTIES.MCP_SERVERS)}
                onSetDefault={() =>
                  handleSetAsDefault(
                    PROMPT_PROPERTIES.MCP_SERVERS,
                    workflowProperties.mcpServers
                  )
                }
              />
            ) : activePage === DRAWER_PAGES.HOOKS ? (
              <SetAsDefaultButton
                property={PROMPT_PROPERTIES.HOOKS}
                show={isDifferentFromGlobal(PROMPT_PROPERTIES.HOOKS)}
                onSetDefault={() =>
                  handleSetAsDefault(
                    PROMPT_PROPERTIES.HOOKS,
                    workflowProperties.hooks
                  )
                }
              />
            ) : undefined
          }
        />
        <div
          className={`px-4 pb-2${activePage === DRAWER_PAGES.MCP ? " flex flex-col flex-1 min-h-0 gap-2" : ` space-y-2${activePage === DRAWER_PAGES.PERMISSIONS ? " min-h-full flex flex-col" : ""}`}`}
        >
          {activePage === DRAWER_PAGES.HARNESS && (
            <>
              {isRunModeFrame && (
                <FormField label="Name" schemaPath="name">
                  <div className="text-xs text-foreground">{frame?.label}</div>
                  <p className="text-xxs text-description-fg">
                    {STARTED_CHILD_SETTING_LOCK_REASON}
                  </p>
                </FormField>
              )}

              {/* Row 1: Harness + Model */}
              <DrawerRow narrow={isNarrow}>
                <FormField
                  label="Harness"
                  schemaPath="harness"
                  htmlFor="settings-harness"
                  description="AI harness for execution"
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.HARNESS}
                      show={isDifferentFromGlobal(PROMPT_PROPERTIES.HARNESS)}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.HARNESS,
                          workflowProperties.harness
                        )
                      }
                    />
                  }
                >
                  <WorkflowVariableValue
                    value={workflowProperties.harness}
                    vars={workflowVars}
                    onClear={() =>
                      postWorkflowPropertiesUpdate({ harness: undefined })
                    }
                  >
                    <HarnessDropdown
                      id="settings-harness"
                      shortcutTarget={PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS}
                      triggerAriaLabel="Harness"
                      value={effectiveHarness}
                      onChange={handleHarnessChange}
                      harnessStatus={harnessStatus}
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
                </FormField>

                <FormField
                  label="Model"
                  schemaPath="model"
                  htmlFor="settings-model"
                  description="AI model for execution"
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.MODEL}
                      show={isDifferentFromGlobal(PROMPT_PROPERTIES.MODEL)}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.MODEL,
                          workflowProperties.model
                        )
                      }
                    />
                  }
                >
                  <WorkflowVariableValue
                    value={workflowProperties.model}
                    vars={workflowVars}
                    onClear={() =>
                      postWorkflowPropertiesUpdate({ model: undefined })
                    }
                  >
                    <CustomSelect
                      id="settings-model"
                      schemaPath="model"
                      shortcutTarget={PICKER_SHORTCUT_TARGETS.WORKFLOW_MODEL}
                      triggerAriaLabel="Model"
                      value={effectiveModel}
                      onChange={handleModelChange}
                      options={
                        currentHarnessModels.length === 0
                          ? [
                              {
                                value: "",
                                label: "Loading models...",
                                disabled: true,
                              },
                            ]
                          : currentHarnessModels.map((m) => ({
                              value: m.value,
                              label: m.label,
                              description: m.description,
                            }))
                      }
                      {...modelHiding}
                      nonHideableValues={["default", ""]}
                      warning={modelWarn ?? undefined}
                    />
                  </WorkflowVariableValue>
                </FormField>
              </DrawerRow>

              <DrawerRow narrow={isNarrow}>
                <FormField
                  label={REASONING_EFFORT_UI_LABELS.FIELD}
                  schemaPath="reasoningEffort"
                  htmlFor="settings-reasoning-effort"
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.REASONING_EFFORT}
                      show={isDifferentFromGlobal(
                        PROMPT_PROPERTIES.REASONING_EFFORT
                      )}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.REASONING_EFFORT,
                          workflowProperties.reasoningEffort
                        )
                      }
                    />
                  }
                >
                  {/* Like Model and Execution Mode, the workflow shows its
                      effective value (own, else inherited, else the settings
                      default) and offers no Inherit entry; only steps do. */}
                  <CustomSelect
                    id="settings-reasoning-effort"
                    schemaPath="reasoningEffort"
                    triggerAriaLabel={REASONING_EFFORT_UI_LABELS.FIELD}
                    value={reasoningEffortSelectionFromValue(
                      effectiveReasoningEffort
                    )}
                    onChange={(value) =>
                      postWorkflowPropertiesUpdate({
                        reasoningEffort:
                          reasoningEffortValueFromSelection(value),
                      })
                    }
                    options={reasoningEffortPickerOptions({
                      harness: effectiveHarness,
                      model: effectiveModel,
                      models: currentHarnessModels,
                      inherited: undefined,
                      current: effectiveReasoningEffort,
                    })}
                  />
                  {reasoningEffortNotes.length > 0 && (
                    <FieldDiagnostic
                      id="settings-reasoning-effort-diagnostic"
                      diagnostics={reasoningEffortNotes}
                      className="mt-1"
                    />
                  )}
                </FormField>
                <FormField
                  label="Execution Mode"
                  schemaPath="executionMode"
                  htmlFor="settings-execution-mode"
                  description={EXECUTION_MODE_HELP_TEXT}
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.EXECUTION_MODE}
                      show={isDifferentFromGlobal(
                        PROMPT_PROPERTIES.EXECUTION_MODE
                      )}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.EXECUTION_MODE,
                          workflowProperties.executionMode
                        )
                      }
                    />
                  }
                >
                  <WorkflowVariableValue
                    value={workflowProperties.executionMode}
                    vars={workflowVars}
                    onClear={() =>
                      postWorkflowPropertiesUpdate({ executionMode: undefined })
                    }
                  >
                    <CustomSelect
                      id="settings-execution-mode"
                      schemaPath="executionMode"
                      triggerAriaLabel="Execution Mode"
                      value={effectiveExecutionMode}
                      onChange={handleExecutionModeChange}
                      options={toSelectOptions(
                        EXECUTION_MODE_OPTIONS_META,
                        "executionMode"
                      )}
                    />
                  </WorkflowVariableValue>
                </FormField>
              </DrawerRow>

              {/* Row 2: Agent + Skills */}
              <DrawerRow narrow={isNarrow}>
                <FormField
                  label="Agent"
                  schemaPath="agent"
                  htmlFor="settings-agent"
                  description="Custom agent file (.agent.md)"
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.AGENT}
                      show={isDifferentFromGlobal(PROMPT_PROPERTIES.AGENT)}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.AGENT,
                          workflowProperties.agent
                        )
                      }
                    />
                  }
                >
                  <WorkflowVariableValue
                    value={workflowProperties.agent ?? undefined}
                    vars={workflowVars}
                    onClear={() =>
                      postWorkflowPropertiesUpdate({ agent: undefined })
                    }
                  >
                    <CustomSelect
                      id="settings-agent"
                      schemaPath="agent"
                      triggerAriaLabel="Agent"
                      value={effectiveAgent || ""}
                      onChange={handleAgentChange}
                      options={[
                        ...toSelectOptions(
                          WORKFLOW_AGENT_SELECTION_OPTIONS_META,
                          "agent"
                        ),
                        ...availableAgents.map((agent) =>
                          toAgentSelectOption(agent, agent.name || agent.path)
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
                      nonHideableValues={[]}
                      warning={agentWarn ?? undefined}
                    />
                  </WorkflowVariableValue>
                </FormField>

                <FormField
                  label="Skills"
                  schemaPath="skills"
                  htmlFor="settings-skills"
                  description="Attach skills (frontmatter only, progressive disclosure)"
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.SKILLS}
                      show={isDifferentFromGlobal(PROMPT_PROPERTIES.SKILLS)}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.SKILLS,
                          workflowProperties.skills
                        )
                      }
                    />
                  }
                >
                  <MultiCheckboxDropdown
                    id="settings-skills"
                    triggerAriaLabel="Skills"
                    schemaPath="skills"
                    selectedValues={effectiveSkills}
                    onChange={handleSkillsChange}
                    options={availableSkills.map(toSkillSelectOption)}
                    placeholder="No skills selected"
                    namespace={DROPDOWN_NAMESPACES.SKILLS}
                    hiddenValues={
                      hiddenDropdownOptions[DROPDOWN_NAMESPACES.SKILLS] ?? []
                    }
                    onHideOption={(v) =>
                      hideDropdownOption(DROPDOWN_NAMESPACES.SKILLS, v)
                    }
                    onUnhideOption={(v) =>
                      unhideDropdownOption(DROPDOWN_NAMESPACES.SKILLS, v)
                    }
                    warning={skillsWarn ?? undefined}
                  />
                  {effectiveSkills.length > 0 && (
                    <p className="text-xxs text-description-fg mt-0.5">
                      Active: {effectiveSkills.join(", ")}
                    </p>
                  )}
                </FormField>
              </DrawerRow>

              {/* Row 3: Additional Args (full width) */}
              <FormField
                label="Additional Args"
                schemaPath="additionalArgs"
                description="Extra CLI flags appended to ctrlyoke's standard argument set. Only applies to CLI harnesses."
                setAsDefaultButton={
                  <SetAsDefaultButton
                    property={PROMPT_PROPERTIES.ADDITIONAL_ARGS}
                    show={isDifferentFromGlobal(
                      PROMPT_PROPERTIES.ADDITIONAL_ARGS
                    )}
                    onSetDefault={() =>
                      handleSetAsDefault(
                        PROMPT_PROPERTIES.ADDITIONAL_ARGS,
                        workflowProperties.additionalArgs,
                        effectiveHarness
                      )
                    }
                  />
                }
              >
                <AdditionalArgsEditor
                  id="settings-append-args"
                  aria-label="Additional arguments"
                  harnessId={effectiveHarness}
                  value={additionalArgsInput}
                  onChange={setAdditionalArgsInput}
                  onBlur={() => handleAdditionalArgsChange(additionalArgsInput)}
                  className="w-full text-xs bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border font-mono"
                />
              </FormField>

              {/* Session group: resume, session id and prior context */}
              <h3 className="pt-1 text-xs font-semibold uppercase tracking-wide text-description-fg">
                Session
              </h3>
              <DrawerRow narrow={isNarrow}>
                <PropertyGroup>
                  <FormField
                    label="Resume Session"
                    schemaPath="resumeSession"
                    htmlFor="settings-resume-session"
                    description="Resume Session continues existing session. Session ID below resumes a specific session or reuses another prompt's session (by number). 'Final Step Session' resumes the session established by the Final Step gate."
                    setAsDefaultButton={
                      <SetAsDefaultButton
                        property={PROMPT_PROPERTIES.RESUME_SESSION}
                        show={isDifferentFromGlobal(
                          PROMPT_PROPERTIES.RESUME_SESSION
                        )}
                        onSetDefault={() =>
                          handleSetAsDefault(
                            PROMPT_PROPERTIES.RESUME_SESSION,
                            workflowProperties.resumeSession
                          )
                        }
                      />
                    }
                  >
                    <WorkflowVariableValue
                      value={
                        typeof workflowProperties.resumeSession === "string"
                          ? workflowProperties.resumeSession
                          : undefined
                      }
                      vars={workflowVars}
                      onClear={() =>
                        postWorkflowPropertiesUpdate({
                          resumeSession: undefined,
                        })
                      }
                    >
                      <CustomSelect
                        id="settings-resume-session"
                        schemaPath="resumeSession"
                        shortcutTarget={PICKER_SHORTCUT_TARGETS.WORKFLOW_RESUME}
                        triggerAriaLabel="Resume Session"
                        value={
                          workflowProperties.sessionId ===
                            SESSION_ID_SENTINELS.FINAL_STEP &&
                          effectiveResumeSession
                            ? SESSION_ID_SENTINELS.FINAL_STEP
                            : effectiveResumeSession
                              ? RESUME_SESSION_SELECTIONS.YES
                              : RESUME_SESSION_SELECTIONS.NO
                        }
                        onChange={handleResumeSessionChange}
                        options={[...getResumeSessionOptions()]}
                      />
                    </WorkflowVariableValue>
                    {/* Session ID input — always visible, grayed out when not applicable */}
                    <div
                      className={`mt-1 ${
                        effectiveResumeSession &&
                        workflowProperties.sessionId !==
                          SESSION_ID_SENTINELS.FINAL_STEP
                          ? ""
                          : "opacity-50 pointer-events-none"
                      }`}
                      title={
                        !effectiveResumeSession
                          ? "Enable Resume Session to specify a Session ID"
                          : workflowProperties.sessionId ===
                              SESSION_ID_SENTINELS.FINAL_STEP
                            ? "Using Final Step Session — no explicit Session ID needed"
                            : undefined
                      }
                    >
                      <input
                        type="text"
                        id="settings-session-id"
                        aria-label="Session ID"
                        value={sessionIdInput}
                        onChange={(e) => setSessionIdInput(e.target.value)}
                        onBlur={(e) => handleSessionIdChange(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === KEYBOARD_KEYS.ENTER)
                            e.currentTarget.blur();
                        }}
                        placeholder="Session ID, prompt number, or blank for auto-resume"
                        className="w-full px-2 text-xs bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border h-(--cy-input-height)"
                        title="Enter session ID (UUID), prompt number (e.g., 1, 2, 3), or leave blank for auto-resume. Auto-resume continues the most recent session from an earlier prompt using the same harness."
                      />
                      {effectiveResumeSession &&
                        workflowProperties.sessionId !==
                          SESSION_ID_SENTINELS.FINAL_STEP &&
                        !sessionIdInput && (
                          <AutoResumeStatusRow preview={autoResumePreview} />
                        )}
                    </div>
                  </FormField>
                </PropertyGroup>

                <PropertyGroup>
                  <FormField
                    label="Prior Context"
                    schemaPath="priorContext"
                    htmlFor="settings-prior-context"
                    description="Send prior step outputs with the prompt"
                    setAsDefaultButton={
                      <SetAsDefaultButton
                        property={PROMPT_PROPERTIES.PRIOR_CONTEXT}
                        show={isDifferentFromGlobal(
                          PROMPT_PROPERTIES.PRIOR_CONTEXT
                        )}
                        onSetDefault={() =>
                          handleSetAsDefault(
                            PROMPT_PROPERTIES.PRIOR_CONTEXT,
                            workflowProperties.priorContext
                          )
                        }
                      />
                    }
                  >
                    <PriorContextSelect
                      id="settings-prior-context"
                      detailId="settings-prior-context-detail"
                      schemaPath="priorContext"
                      value={effectivePriorContext}
                      onChange={handlePriorContextChange}
                      detail={
                        workflowProperties.priorContextDetail ??
                        PRIOR_CONTEXT_DETAILS.FULL
                      }
                      onDetailChange={handlePriorContextDetailChange}
                    />
                  </FormField>
                </PropertyGroup>
              </DrawerRow>

              {/* Worktree group: the mode selector and the fields it reveals */}
              <PropertyGroup>
                <WorktreeConfigEditor
                  idPrefix="settings"
                  label="Worktree"
                  disabled={isRunModeFrame}
                  value={worktreeEditorValue}
                  presets={worktreePresetCatalog}
                  library={worktreeLibrary}
                  inheritLabel={worktreeInheritLabel}
                  options={
                    isInlineProjection
                      ? INLINE_WORKTREE_OPTIONS
                      : worktreeInheritLabel
                        ? ROOT_INHERIT_DEFAULT_OPTIONS
                        : WORKFLOW_WORKTREE_OPTIONS
                  }
                  seedDefaults={resolvedDefaultWorktree}
                  onChange={handleWorktreeChange}
                  // The containing catalog of an inline projection belongs to
                  // its parent's view, which this panel can't reveal.
                  onEditPreset={
                    isInlineProjection
                      ? undefined
                      : (name) =>
                          useUiStore.getState().revealWorktreePresets(name, {
                            mobile: isMobileMode,
                          })
                  }
                  narrow={isNarrow}
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.WORKTREE}
                      show={
                        isDifferentFromGlobal(PROMPT_PROPERTIES.WORKTREE) &&
                        canSetWorktreeAsDefault
                      }
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.WORKTREE,
                          workflowProperties.worktree
                        )
                      }
                    />
                  }
                />

                {isRunModeFrame && (
                  <p className="text-xxs text-description-fg">
                    {STARTED_CHILD_SETTING_LOCK_REASON}
                  </p>
                )}

                {!isInlineProjection && (
                  <ManagePresetsLink
                    catalog="worktree"
                    onClick={() =>
                      useUiStore.getState().revealWorktreePresets(undefined, {
                        mobile: isMobileMode,
                      })
                    }
                  />
                )}

                {workflowProperties.worktree === undefined &&
                  effectiveWorktreeMode !== undefined &&
                  effectiveWorktreeMode !== WORKTREE_MODE_SELECTIONS.NONE &&
                  effectiveWorktreeMode !==
                    WORKTREE_MODE_SELECTIONS.INHERIT && (
                    <p className="text-xxs text-warning-fg" role="status">
                      This worktree default is inherited from settings.
                      {effectiveWorktreeMode === WORKTREE_MODES.NAMED &&
                        " It uses one workspace-wide exclusive lease, so concurrent runs of this workflow serialize on the same branch."}
                    </p>
                  )}
              </PropertyGroup>
            </>
          )}

          {activePage === DRAWER_PAGES.DEFINITIONS && (
            <>
              <PropertyGroup>
                <FormField
                  label="Variables"
                  schemaPath="vars"
                  description="Workflow-level defaults for {{name}} substitution in prompt text, model, additional arguments, hook command/env, pre- and end-condition script/env and retry prompts, script-step script/env, and worktree setup commands. CLI --var values override these defaults. Unresolved placeholders remain literal text and are reported as an advisory."
                >
                  <KeyValueRowsEditor
                    label="name=value"
                    id={WORKFLOW_VARS_EDITOR_ID}
                    ariaLabel="Variables"
                    value={workflowProperties.vars ?? {}}
                    onChange={handleVarsChange}
                    keyKind="variable"
                    entryNoun="variable"
                  />
                </FormField>
              </PropertyGroup>

              <h3 className="pt-2 text-xs font-semibold uppercase tracking-wide text-description-fg">
                Presets
              </h3>
              <PropertyGroup>
                <div className="flex items-center justify-between gap-2">
                  <button
                    id="settings-condition-presets"
                    type="button"
                    aria-expanded={presetsExpanded}
                    onClick={() => setPresetsExpanded(!presetsExpanded)}
                    className="flex min-w-0 items-center gap-1 text-left text-xs font-semibold uppercase text-description-fg transition-colors hover:text-foreground"
                  >
                    <Icon
                      name="chevron-right"
                      className={`shrink-0 text-xs transition-transform duration-150 ${
                        presetsExpanded ? "rotate-90" : ""
                      }`}
                    />
                    <span className="truncate">
                      Condition presets (
                      {Object.keys(workflowProperties.conditions ?? {}).length})
                    </span>
                  </button>
                  <UnusedPresetsActions
                    names={unusedConditionNames}
                    onRemove={(names) =>
                      postWorkflowPropertiesUpdate({
                        conditions: withoutPresets(
                          workflowProperties.conditions,
                          names
                        ),
                      })
                    }
                  />
                  <OpenPresetLibraryButton
                    catalog="condition"
                    landmark={
                      SETTINGS_CATALOG["landmark:definitions.conditionPresets"]
                    }
                    narrow={isNarrow}
                  />
                </div>
                <AnimatedSection visible={presetsExpanded}>
                  <div className="space-y-2">
                    <p className="text-xs text-description-fg">
                      {PRESET_SECTION_INTRO} {PRESET_EDITS_NOTE}
                    </p>
                    <ConditionPresetsEditor
                      key={presetRevealNonce}
                      value={Object.fromEntries(
                        presetRows.map((row) => [row.name, row.preset])
                      )}
                      onChange={(edited) =>
                        postWorkflowPropertiesUpdate({
                          conditions: workflowPresetsFromRows(
                            workflowProperties.conditions,
                            presetRows,
                            edited
                          ),
                        })
                      }
                      useCounts={presetUseCounts}
                      warnUnusedHidden
                      deletableNames={workflowOnlyPresetNames(presetRows)}
                      readOnly={presetRows
                        .filter((row) => !row.included)
                        .map((row) => row.name)}
                      renderLeading={(name) => {
                        const row = presetRows.find((r) => r.name === name);
                        if (!row) return null;
                        return (
                          <PresetIncludeCheckbox
                            row={row}
                            uses={presetUseCounts?.[name] ?? 0}
                            onToggleInclude={(include) =>
                              postWorkflowPropertiesUpdate({
                                conditions: togglePresetRow(
                                  workflowProperties.conditions,
                                  row,
                                  include
                                ),
                              })
                            }
                          />
                        );
                      }}
                      renderDetails={(name) => {
                        const row = presetRows.find((r) => r.name === name);
                        if (!row) return null;
                        return (
                          <PresetRowControls
                            row={row}
                            unused={
                              row.included &&
                              (presetUseCounts?.[name] ?? 0) === 0
                            }
                            library={{
                              settingsPath: SETTING_PATHS.CONDITION_PRESETS,
                              perScope: (settings) =>
                                settings.conditionPresetsByScope,
                              scopeAriaLabel: (presetName) =>
                                `Library scope for ${presetName}`,
                            }}
                            onReset={() => {
                              const source = row.sourcePreset;
                              if (!source) return;
                              postWorkflowPropertiesUpdate({
                                conditions: {
                                  ...workflowProperties.conditions,
                                  [name]: structuredClone(source),
                                },
                              });
                            }}
                          />
                        );
                      }}
                      expandedName={expandedPresetName}
                      narrow={isNarrow}
                    />
                  </div>
                </AnimatedSection>
              </PropertyGroup>

              <PropertyGroup>
                <div className="flex items-center justify-between gap-2">
                  <button
                    id="settings-worktree-presets"
                    type="button"
                    aria-expanded={worktreePresetsExpanded}
                    onClick={() =>
                      setWorktreePresetsExpanded(!worktreePresetsExpanded)
                    }
                    className="flex min-w-0 items-center gap-1 text-left text-xs font-semibold uppercase text-description-fg transition-colors hover:text-foreground"
                  >
                    <Icon
                      name="chevron-right"
                      className={`shrink-0 text-xs transition-transform duration-150 ${
                        worktreePresetsExpanded ? "rotate-90" : ""
                      }`}
                    />
                    <span className="truncate">
                      Worktree presets (
                      {
                        Object.keys(workflowProperties.worktreePresets ?? {})
                          .length
                      }
                      )
                    </span>
                  </button>
                  <UnusedPresetsActions
                    names={unusedWorktreeNames}
                    onRemove={(names) =>
                      postWorkflowPropertiesUpdate({
                        worktreePresets: withoutPresets(
                          workflowProperties.worktreePresets,
                          names
                        ),
                      })
                    }
                  />
                  <OpenPresetLibraryButton
                    catalog="worktree"
                    landmark={
                      SETTINGS_CATALOG["landmark:definitions.worktreePresets"]
                    }
                    narrow={isNarrow}
                  />
                </div>
                <AnimatedSection visible={worktreePresetsExpanded}>
                  <div className="space-y-2">
                    <p className="text-xs text-description-fg">
                      {PRESET_SECTION_INTRO} {PRESET_EDITS_NOTE}
                    </p>
                    <WorktreePresetsEditor
                      key={worktreePresetRevealNonce}
                      presets={Object.fromEntries(
                        worktreePresetRows.map((row) => [row.name, row.preset])
                      )}
                      onChange={(edited) =>
                        postWorkflowPropertiesUpdate({
                          worktreePresets: workflowPresetsFromRows(
                            workflowProperties.worktreePresets,
                            worktreePresetRows,
                            edited
                          ),
                        })
                      }
                      useCounts={worktreePresetUseCounts}
                      warnUnusedHidden
                      deletableNames={workflowOnlyPresetNames(
                        worktreePresetRows
                      )}
                      readOnly={worktreePresetRows
                        .filter((row) => !row.included)
                        .map((row) => row.name)}
                      renderLeading={(name) => {
                        const row = worktreePresetRows.find(
                          (r) => r.name === name
                        );
                        if (!row) return null;
                        return (
                          <PresetIncludeCheckbox
                            row={row}
                            uses={worktreePresetUseCounts?.[name] ?? 0}
                            onToggleInclude={(include) =>
                              postWorkflowPropertiesUpdate({
                                worktreePresets: togglePresetRow(
                                  workflowProperties.worktreePresets,
                                  row,
                                  include
                                ),
                              })
                            }
                          />
                        );
                      }}
                      renderDetails={(name) => {
                        const row = worktreePresetRows.find(
                          (r) => r.name === name
                        );
                        if (!row) return null;
                        return (
                          <PresetRowControls
                            row={row}
                            unused={
                              row.included &&
                              (worktreePresetUseCounts?.[name] ?? 0) === 0
                            }
                            library={{
                              settingsPath: SETTING_PATHS.WORKTREE_PRESETS,
                              perScope: (settings) =>
                                settings.worktreePresetsByScope,
                              scopeAriaLabel: (presetName) =>
                                `Library scope for ${presetName}`,
                            }}
                            onReset={() => {
                              const source = row.sourcePreset;
                              if (!source) return;
                              postWorkflowPropertiesUpdate({
                                worktreePresets: {
                                  ...workflowProperties.worktreePresets,
                                  [name]: structuredClone(source),
                                },
                              });
                            }}
                          />
                        );
                      }}
                      worktree={
                        typeof effectiveWorktree === "object"
                          ? effectiveWorktree
                          : undefined
                      }
                      narrow={isNarrow}
                      expandedName={expandedWorktreePresetName}
                    />
                  </div>
                </AnimatedSection>
              </PropertyGroup>

              <PropertyGroup>
                <div className="flex items-center justify-between gap-2">
                  <button
                    id="settings-step-presets"
                    type="button"
                    aria-expanded={stepPresetsExpanded}
                    onClick={() => setStepPresetsExpanded(!stepPresetsExpanded)}
                    className="flex min-w-0 items-center gap-1 text-left text-xs font-semibold uppercase text-description-fg transition-colors hover:text-foreground"
                  >
                    <Icon
                      name="chevron-right"
                      className={`shrink-0 text-xs transition-transform duration-150 ${
                        stepPresetsExpanded ? "rotate-90" : ""
                      }`}
                    />
                    <span className="truncate">
                      Step presets ({Object.keys(ownStepPresets).length})
                    </span>
                  </button>
                  {!isRunModeFrame && (
                    <UnusedPresetsActions
                      names={unusedStepPresetNames}
                      onRemove={(names) =>
                        replaceWorkflowStepPresets(
                          ownStepPresets,
                          withoutPresets(ownStepPresets, names)
                        )
                      }
                    />
                  )}
                  <OpenPresetLibraryButton
                    catalog="step"
                    landmark={
                      SETTINGS_CATALOG["landmark:definitions.stepPresets"]
                    }
                    narrow={isNarrow}
                  />
                </div>
                <AnimatedSection visible={stepPresetsExpanded}>
                  <div className="space-y-2">
                    <p className="text-xs text-description-fg">
                      {PRESET_SECTION_INTRO} The Add step menu offers every
                      preset, checked or not. To make your own, use Save as
                      preset on a step.
                    </p>
                    {isRunModeFrame && (
                      <p className="text-xs text-description-fg">
                        {RUN_FRAME_STEP_PRESETS_LOCK_REASON}
                      </p>
                    )}
                    <StepPresetsEditor
                      idPrefix="workflow-step-presets"
                      presets={Object.fromEntries(
                        stepPresetRows.map((row) => [row.name, row.preset])
                      )}
                      onChange={(edited) =>
                        replaceWorkflowStepPresets(
                          ownStepPresets,
                          workflowPresetsFromRows(
                            workflowProperties.stepPresets,
                            stepPresetRows,
                            edited
                          )
                        )
                      }
                      references={stepPresetReferences}
                      onRenamePreset={(from, to, preset) =>
                        saveWorkflowStepPreset(to, preset, { renameFrom: from })
                      }
                      onEditStep={(name) =>
                        openPresetInEditor(
                          STEP_PRESET_SAVE_TARGETS.WORKFLOW,
                          name,
                          ownStepPresets[name]
                        )
                      }
                      deletableNames={workflowOnlyPresetNames(stepPresetRows)}
                      readOnly={
                        isRunModeFrame
                          ? true
                          : stepPresetRows
                              .filter((row) => !row.included)
                              .map((row) => row.name)
                      }
                      warnUnusedHidden
                      useCounts={stepPresetUseCounts}
                      reservedNames={[]}
                      canCreate={false}
                      renderLeading={(name) => {
                        const row = stepPresetRows.find((r) => r.name === name);
                        if (!row || isRunModeFrame) return null;
                        return (
                          <PresetIncludeCheckbox
                            row={row}
                            uses={stepPresetUseCounts[name] ?? 0}
                            referenceNames={stepPresetReferences[name]}
                            onToggleInclude={(include) =>
                              replaceWorkflowStepPresets(
                                ownStepPresets,
                                togglePresetRow(
                                  workflowProperties.stepPresets,
                                  row,
                                  include
                                )
                              )
                            }
                          />
                        );
                      }}
                      renderDetails={(name) => {
                        const row = stepPresetRows.find((r) => r.name === name);
                        if (!row || isRunModeFrame) return null;
                        return (
                          <PresetRowControls
                            row={row}
                            unused={
                              row.included &&
                              (stepPresetUseCounts[name] ?? 0) === 0
                            }
                            library={{
                              settingsPath: SETTING_PATHS.STEP_PRESETS,
                              perScope: (settings) =>
                                settings.stepPresetsByScope,
                              scopeAriaLabel: (presetName) =>
                                `Library scope for ${presetName}`,
                            }}
                            onReset={() => {
                              const source = row.sourcePreset;
                              if (!source) return;
                              replaceWorkflowStepPresets(ownStepPresets, {
                                ...ownStepPresets,
                                [name]: structuredClone(source),
                              });
                            }}
                          />
                        );
                      }}
                      narrow={isNarrow}
                    />
                  </div>
                </AnimatedSection>
              </PropertyGroup>
            </>
          )}
          {activePage === DRAWER_PAGES.VALIDATION && (
            <div className="space-y-4">
              <PropertyGroup>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="settings-pre-condition-mode"
                    className="text-xs font-semibold uppercase text-description-fg"
                  >
                    Pre-Condition
                  </label>
                  {canSetConditionAsDefault(preConditionSource) && (
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.PRE_CONDITION}
                      show={isDifferentFromGlobal(
                        PROMPT_PROPERTIES.PRE_CONDITION
                      )}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.PRE_CONDITION,
                          workflowProperties.preCondition
                        )
                      }
                    />
                  )}
                </div>
                <ConditionSourceSelect
                  id="settings-pre-condition-mode"
                  schemaPath="preCondition"
                  triggerAriaLabel="Pre-Condition"
                  site={CONDITION_USE_SITES.PRE_CONDITION}
                  conditions={workflowProperties.conditions}
                  library={conditionLibrary}
                  onManagePresets={manageConditionPresets}
                  value={preConditionSource}
                  onChange={changeConditionSource(
                    PROMPT_PROPERTIES.PRE_CONDITION
                  )}
                />
                <AnimatedSection
                  visible={
                    preConditionSource.kind === CONDITION_SOURCE_KINDS.CUSTOM
                  }
                >
                  <div className="space-y-3">
                    <ScriptConditionEditor
                      variant={PROMPT_PROPERTIES.PRE_CONDITION}
                      schemaPath="preCondition"
                      value={effectivePreCondition}
                      onChange={(updated: ScriptConditionValue) =>
                        updateCondition(
                          PROMPT_PROPERTIES.PRE_CONDITION,
                          updated as WorkflowProperties["preCondition"]
                        )
                      }
                      narrow={isNarrow}
                      idPrefix="settings-pre"
                    />
                  </div>
                </AnimatedSection>
                {preConditionSource.kind === CONDITION_SOURCE_KINDS.PRESET &&
                  isConditionReference(effectivePreCondition) && (
                    <PresetReferenceSummary
                      reference={effectivePreCondition}
                      conditions={workflowProperties.conditions}
                      site={CONDITION_USE_SITES.PRE_CONDITION}
                      onChange={(next) =>
                        updateCondition(PROMPT_PROPERTIES.PRE_CONDITION, next)
                      }
                      onCustomize={(condition) =>
                        updateCondition(
                          PROMPT_PROPERTIES.PRE_CONDITION,
                          condition
                        )
                      }
                      idPrefix="settings-pre"
                    />
                  )}
                <ManagePresetsLink
                  catalog="condition"
                  onClick={() =>
                    useUiStore.getState().revealConditionPresets(undefined, {
                      mobile: isMobileMode,
                    })
                  }
                />
              </PropertyGroup>

              <PropertyGroup>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="settings-end-condition-mode"
                    className="text-xs font-semibold uppercase text-description-fg"
                  >
                    End Condition
                  </label>
                  {canSetConditionAsDefault(endConditionSource) && (
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.END_CONDITION}
                      show={isDifferentFromGlobal(
                        PROMPT_PROPERTIES.END_CONDITION
                      )}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.END_CONDITION,
                          workflowProperties.endCondition
                        )
                      }
                    />
                  )}
                </div>
                <ConditionSourceSelect
                  id="settings-end-condition-mode"
                  schemaPath="endCondition"
                  triggerAriaLabel="End Condition"
                  site={CONDITION_USE_SITES.END_CONDITION}
                  conditions={workflowProperties.conditions}
                  library={conditionLibrary}
                  onManagePresets={manageConditionPresets}
                  value={endConditionSource}
                  onChange={changeConditionSource(
                    PROMPT_PROPERTIES.END_CONDITION
                  )}
                />
                <AnimatedSection
                  visible={
                    endConditionSource.kind === CONDITION_SOURCE_KINDS.CUSTOM
                  }
                >
                  <div className="space-y-3">
                    <ScriptConditionEditor
                      variant={PROMPT_PROPERTIES.END_CONDITION}
                      schemaPath="endCondition"
                      value={effectiveEndCondition}
                      onChange={(updated: ScriptConditionValue) =>
                        updateCondition(
                          PROMPT_PROPERTIES.END_CONDITION,
                          updated as WorkflowProperties["endCondition"]
                        )
                      }
                      narrow={isNarrow}
                      idPrefix="settings-end"
                    />
                  </div>
                </AnimatedSection>
                {endConditionSource.kind === CONDITION_SOURCE_KINDS.PRESET &&
                  isConditionReference(effectiveEndCondition) && (
                    <PresetReferenceSummary
                      reference={effectiveEndCondition}
                      conditions={workflowProperties.conditions}
                      site={CONDITION_USE_SITES.END_CONDITION}
                      onChange={(next) =>
                        updateCondition(PROMPT_PROPERTIES.END_CONDITION, next)
                      }
                      onCustomize={(condition) =>
                        updateCondition(
                          PROMPT_PROPERTIES.END_CONDITION,
                          condition
                        )
                      }
                      idPrefix="settings-end"
                    />
                  )}
                <ManagePresetsLink
                  catalog="condition"
                  onClick={() =>
                    useUiStore.getState().revealConditionPresets(undefined, {
                      mobile: isMobileMode,
                    })
                  }
                />
              </PropertyGroup>

              {/* Error Behavior Section */}
              <PropertyGroup>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="settings-error-on-error"
                    className="text-xs font-semibold uppercase text-description-fg"
                  >
                    Error Behavior
                  </label>
                  <SetAsDefaultButton
                    property={PROMPT_PROPERTIES.ERROR_BEHAVIOR}
                    show={isDifferentFromGlobal(
                      PROMPT_PROPERTIES.ERROR_BEHAVIOR
                    )}
                    onSetDefault={() =>
                      handleSetAsDefault(
                        PROMPT_PROPERTIES.ERROR_BEHAVIOR,
                        workflowProperties.errorBehavior
                      )
                    }
                  />
                </div>
                <p className="text-xs text-description-fg">
                  What to do if a pre-condition, prompt/harness, end-condition,
                  or script step encounters an internal error: stop, retry, or
                  continue.
                </p>
                <ErrorBehaviorEditor
                  schemaPath="errorBehavior"
                  value={effectiveErrorBehavior}
                  onChange={handleErrorBehaviorChange}
                  idPrefix="settings-error"
                  onClearVariable={() =>
                    postWorkflowPropertiesUpdate({ errorBehavior: undefined })
                  }
                />
              </PropertyGroup>

              {/* Quota Guard Section */}
              <PropertyGroup>
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="settings-usage-guard-enabled"
                    title={schemaFieldTitle("Quota Guard", "usageGuard")}
                    className="flex items-center gap-2 text-xs font-semibold uppercase text-description-fg cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      id="settings-usage-guard-enabled"
                      aria-label="Enable Quota Guard"
                      checked={effectiveUsageGuard != null}
                      onChange={(e) => handleUsageGuardToggle(e.target.checked)}
                      className="w-4 h-4 accent-focus-border cursor-pointer mt-1"
                    />
                    Quota Guard
                  </label>
                  <SetAsDefaultButton
                    property={PROMPT_PROPERTIES.USAGE_GUARD}
                    show={isDifferentFromGlobal(PROMPT_PROPERTIES.USAGE_GUARD)}
                    onSetDefault={() =>
                      handleSetAsDefault(
                        PROMPT_PROPERTIES.USAGE_GUARD,
                        workflowProperties.usageGuard ?? null
                      )
                    }
                  />
                </div>
                <p className="text-xs text-description-fg">
                  Pause between steps before a harness runs out of quota, and
                  resume when its window resets.
                </p>
                <AnimatedSection visible={effectiveUsageGuard != null}>
                  {effectiveUsageGuard && (
                    <UsageGuardEditor
                      value={effectiveUsageGuard}
                      onChange={(usageGuard) =>
                        postWorkflowPropertiesUpdate({ usageGuard })
                      }
                      schemaPath="usageGuard"
                      idPrefix="settings-usage-guard"
                      primaryHarness={effectiveHarness as HarnessId}
                    />
                  )}
                </AnimatedSection>
              </PropertyGroup>

              <FormField
                label="Max Steps"
                schemaPath="maxSteps"
                htmlFor="settings-max-steps"
                setAsDefaultButton={
                  <SetAsDefaultButton
                    property={PROMPT_PROPERTIES.MAX_STEPS}
                    show={isDifferentFromGlobal(PROMPT_PROPERTIES.MAX_STEPS)}
                    onSetDefault={() =>
                      handleSetAsDefault(
                        PROMPT_PROPERTIES.MAX_STEPS,
                        workflowProperties.maxSteps
                      )
                    }
                  />
                }
              >
                <LimitSelect
                  id="settings-max-steps"
                  label="Max Steps"
                  path="maxSteps"
                  value={workflowProperties.maxSteps}
                  onChange={handleMaxStepsChange}
                  acceptsVariable
                  inheritLabel={
                    isUnlimited(globalSettings.maxSteps)
                      ? "Unlimited"
                      : String(globalSettings.maxSteps)
                  }
                  customFallback={
                    isUnlimited(globalSettings.maxSteps)
                      ? DEFAULT_MAX_STEPS
                      : globalSettings.maxSteps
                  }
                />
              </FormField>
            </div>
          )}

          {activePage === DRAWER_PAGES.MCP && (
            <div className="flex-1 flex flex-col min-h-0">
              <McpServersEditor
                controlId="settings-mcp-servers"
                value={effectiveMcpServers as McpServersValue}
                onChange={handleMcpServersChange}
                showDefault={false}
                fillHeight={true}
                diagnostics={mcpDiagnostics}
                builtInFootnote={
                  <McpPresetSummary
                    counts={countAgentPresets({
                      steps: workflowProperties.stepPresets,
                      conditions: workflowProperties.conditions,
                      worktrees: workflowProperties.worktreePresets,
                    })}
                    ctrlyokeAttached={includesCtrlYokeServer(
                      effectiveMcpServers
                    )}
                    onOpenPresets={() =>
                      setActivePage(DRAWER_PAGES.DEFINITIONS)
                    }
                  />
                }
              />
            </div>
          )}

          {activePage === DRAWER_PAGES.PERMISSIONS && (
            <div className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 flex flex-col min-h-0 gap-2">
                {/* Sandbox group: Mode only means something while the sandbox is On. */}
                <PropertyGroup>
                  <FormField
                    label={SANDBOX_UI_LABELS.FIELD}
                    schemaPath="sandbox"
                    htmlFor="settings-sandbox"
                  >
                    <CustomSelect
                      id="settings-sandbox"
                      triggerAriaLabel={SANDBOX_UI_LABELS.FIELD}
                      value={sandboxSelectionFromValue(
                        workflowProperties.sandbox
                      )}
                      onChange={(value) => {
                        const sandbox = sandboxValueFromSelection(value);
                        postWorkflowPropertiesUpdate({ sandbox });
                      }}
                      options={sandboxSelectOptions(globalSettings.sandbox)}
                    />
                    {sandboxSupport && (
                      <FieldDiagnostic
                        id="settings-sandbox-diagnostic"
                        diagnostics={[sandboxSupport]}
                        className="mt-1"
                      />
                    )}
                  </FormField>
                  <AnimatedSection visible={sandboxModeVisible}>
                    <FormField
                      label={SANDBOX_UI_LABELS.MODE_FIELD}
                      schemaPath="sandboxMode"
                      htmlFor="settings-sandbox-mode"
                    >
                      <CustomSelect
                        id="settings-sandbox-mode"
                        schemaPath="sandboxMode"
                        triggerAriaLabel={SANDBOX_UI_LABELS.MODE_FIELD}
                        value={sandboxModeSelectionFromValue(
                          workflowProperties.sandboxMode
                        )}
                        onChange={(value) => {
                          const sandboxMode =
                            sandboxModeValueFromSelection(value);
                          postWorkflowPropertiesUpdate({ sandboxMode });
                        }}
                        options={sandboxModeSelectOptions(
                          globalSettings.sandboxMode
                        )}
                      />
                    </FormField>
                  </AnimatedSection>
                </PropertyGroup>

                <PropertyGroup>
                  <FormField
                    label="Trusted External Roots"
                    schemaPath="trustedExternalRoots"
                    htmlFor="settings-trusted-external-roots-mode"
                    description="Restrict this workflow to selected external directories, inherit the user and workspace roots, or disable external-root access."
                  >
                    {isInlineProjection ? (
                      <InlineTrustedRootsReadOnly
                        fileChild={isFileFrame}
                        reason={
                          isFileFrame && isRunModeFrame
                            ? STARTED_CHILD_SETTING_LOCK_REASON
                            : undefined
                        }
                        roots={
                          isFileFrame
                            ? workflowProperties.trustedExternalRoots ===
                              undefined
                              ? liveTrustedExternalRoots
                              : workflowProperties.trustedExternalRoots
                            : inheritedTrustedRoots === undefined
                              ? liveTrustedExternalRoots
                              : inheritedTrustedRoots
                        }
                      />
                    ) : (
                      <CustomSelect
                        id="settings-trusted-external-roots-mode"
                        schemaPath="trustedExternalRoots"
                        triggerAriaLabel="Trusted External Roots"
                        value={trustedRootsMode}
                        onChange={handleTrustedRootsModeChange}
                        options={toSelectOptions(
                          TRUSTED_ROOTS_SELECTION_OPTIONS_META,
                          "trustedExternalRoots"
                        ).map((option) =>
                          option.value === TRUSTED_ROOTS_MODES.INHERIT
                            ? {
                                ...option,
                                label: `Inherit (${liveTrustedExternalRoots.length > 0 ? "Custom" : "None"})`,
                              }
                            : option
                        )}
                      />
                    )}
                    {!isInlineProjection &&
                      trustedRootsMode === TRUSTED_ROOTS_MODES.CUSTOM && (
                        <TrustedRootsListEditor
                          entries={trustedRootsInput.map((path) => ({ path }))}
                          showDecisionStatus={false}
                          onAdd={handleTrustedRootAdd}
                          onBrowse={handleBrowseTrustedRoot}
                          onRemove={handleTrustedRootRemove}
                        />
                      )}
                  </FormField>
                </PropertyGroup>

                <FormField
                  label="Secrets"
                  schemaPath="secrets"
                  htmlFor="settings-secrets"
                  description="Grant named credentials to this workflow. Inline !NAME references in prompt text are always granted."
                  setAsDefaultButton={
                    <SetAsDefaultButton
                      property={PROMPT_PROPERTIES.SECRETS}
                      show={isDifferentFromGlobal(PROMPT_PROPERTIES.SECRETS)}
                      onSetDefault={() =>
                        handleSetAsDefault(
                          PROMPT_PROPERTIES.SECRETS,
                          workflowProperties.secrets
                        )
                      }
                    />
                  }
                >
                  <MultiCheckboxDropdown
                    id="settings-secrets"
                    selectedValues={resolvedSecretGrants}
                    onChange={handleSecretsChange}
                    options={secretOptions}
                    placeholder="No secrets granted"
                    lockedValues={inlineSecretGrantNames}
                    nonHideableValues={secretNames}
                    warning={
                      unresolvedSecretNames.length > 0
                        ? `${unresolvedSecretNames.length} unresolved secret${unresolvedSecretNames.length === 1 ? "" : "s"}`
                        : undefined
                    }
                  />
                  {resolvedSecretGrants.length > 0 && (
                    <p className="mt-0.5 text-xxs text-description-fg">
                      Active: {resolvedSecretGrants.join(", ")}
                    </p>
                  )}
                  <FieldDiagnostic
                    id="settings-secrets-diagnostic"
                    diagnostics={unresolvedSecretDiagnostics}
                  />
                </FormField>

                {/* Permission Mode sits in one group with the lists it governs. */}
                <PropertyGroup className="flex-1 flex flex-col min-h-0 gap-2">
                  <FormField
                    label="Tool Permission Mode"
                    schemaPath="toolPermissions.mode"
                    htmlFor="settings-permission-mode"
                    description="Tool permission mode for CLI harnesses"
                    setAsDefaultButton={
                      <SetAsDefaultButton
                        property={PROMPT_PROPERTIES.TOOL_PERMISSIONS}
                        show={isDifferentFromGlobal(
                          PROMPT_PROPERTIES.TOOL_PERMISSIONS
                        )}
                        onSetDefault={() =>
                          handleSetAsDefault(
                            PROMPT_PROPERTIES.TOOL_PERMISSIONS,
                            workflowProperties.toolPermissions
                          )
                        }
                      />
                    }
                  >
                    <CustomSelect
                      id="settings-permission-mode"
                      schemaPath="toolPermissions.mode"
                      triggerAriaLabel="Tool Permission Mode"
                      value={permMode}
                      onChange={(mode) => {
                        handleToolPermissionsChange({
                          ...(workflowProperties.toolPermissions ?? {}),
                          mode: mode as ToolPermissionMode,
                          allowedTools: allowedToolsInput,
                          deniedTools: deniedToolsInput,
                        });
                      }}
                      options={toSelectOptions(
                        PERMISSION_MODE_OPTIONS_META,
                        "toolPermissions.mode"
                      )}
                      warning={
                        modeDiagnostics.find(
                          (diagnostic) =>
                            diagnostic.severity ===
                            COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
                        )?.message
                      }
                      warningId="settings-permission-mode-diagnostic"
                    />
                  </FormField>

                  <FormField
                    label="Headless Approval Requests"
                    schemaPath="toolPermissions.headlessApprovals"
                    htmlFor="settings-headless-approvals"
                    description="Used by headless Claude Code and Qwen Code steps when a tool request needs human approval."
                    setAsDefaultButton={
                      <SetAsDefaultButton
                        property="toolPermissions.headlessApprovals"
                        show={
                          toolPerms?.headlessApprovals !== undefined &&
                          toolPerms.headlessApprovals !==
                            inheritedHeadlessApprovalPolicy
                        }
                        onSetDefault={() =>
                          handleSetAsDefault(
                            "toolPermissions.headlessApprovals",
                            effectiveHeadlessApprovalPolicy
                          )
                        }
                      />
                    }
                  >
                    <CustomSelect
                      id="settings-headless-approvals"
                      schemaPath="toolPermissions.headlessApprovals"
                      triggerAriaLabel="Headless Approval Requests"
                      value={
                        toolPerms?.headlessApprovals ?? INHERIT_DEFAULT_OPTION
                      }
                      onChange={(value) => {
                        const current = workflowProperties.toolPermissions;
                        if (current === null) return;
                        const next = {
                          ...(current ?? {}),
                          mode: current?.mode ?? permMode,
                          allowedTools:
                            current?.allowedTools ??
                            effectiveAllowedTools ??
                            [],
                          deniedTools:
                            current?.deniedTools ?? effectiveDeniedTools ?? [],
                        };
                        if (value === INHERIT_DEFAULT_OPTION) {
                          delete next.headlessApprovals;
                          handleToolPermissionsChange(
                            Object.keys(next).length > 0 ? next : undefined
                          );
                        } else {
                          handleToolPermissionsChange({
                            ...next,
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
                      disabled={permMode === PERMISSION_MODES.NONE}
                    />
                  </FormField>

                  <FormField
                    label="Headless Approval Timeout (seconds)"
                    schemaPath="toolPermissions.headlessApprovalTimeoutSec"
                    htmlFor="settings-headless-approval-timeout"
                    description="Maximum time a connected dashboard has to answer a headless approval request."
                  >
                    <div className="flex items-center gap-2">
                      <input
                        id="settings-headless-approval-timeout"
                        type="number"
                        min={1}
                        max={600}
                        step={1}
                        value={headlessApprovalTimeoutInput}
                        disabled={permMode === PERMISSION_MODES.NONE}
                        aria-label="Headless approval timeout in seconds"
                        onChange={(event) =>
                          setHeadlessApprovalTimeoutInput(event.target.value)
                        }
                        onBlur={() => {
                          const parsed = Number(headlessApprovalTimeoutInput);
                          const value = Number.isFinite(parsed)
                            ? Math.max(1, Math.min(600, Math.round(parsed)))
                            : (globalSettings.toolPermissions
                                .headlessApprovalTimeoutSec ??
                              HEADLESS_APPROVAL_DEFAULT_TIMEOUT_SEC);
                          setHeadlessApprovalTimeoutInput(String(value));
                          const current = workflowProperties.toolPermissions;
                          if (current === null) return;
                          handleToolPermissionsChange({
                            ...(current ?? {}),
                            mode: current?.mode ?? permMode,
                            allowedTools:
                              current?.allowedTools ??
                              effectiveAllowedTools ??
                              [],
                            deniedTools:
                              current?.deniedTools ??
                              effectiveDeniedTools ??
                              [],
                            headlessApprovalTimeoutSec: value,
                          });
                        }}
                        className="w-full max-w-32 rounded-sm border border-input-border bg-input-bg px-2 py-1 text-sm text-input-fg focus:border-focus-border focus:outline-hidden disabled:cursor-not-allowed disabled:opacity-50"
                      />
                      {toolPerms?.headlessApprovalTimeoutSec !== undefined && (
                        <button
                          type="button"
                          className="text-xs text-description-fg underline hover:text-foreground"
                          onClick={() => {
                            const current = workflowProperties.toolPermissions;
                            if (!current) return;
                            const {
                              headlessApprovalTimeoutSec: _timeout,
                              ...next
                            } = current;
                            handleToolPermissionsChange(
                              Object.keys(next).length > 0 ? next : undefined
                            );
                          }}
                        >
                          Use default
                        </button>
                      )}
                    </div>
                  </FormField>

                  {/* Allowed / Denied Tools textareas — always visible, disabled by mode */}
                  <div className="flex-1 flex flex-col gap-2 min-h-0">
                    <FormField
                      label="Allowed Tools"
                      schemaPath="toolPermissions.allowedTools"
                      description="Tool patterns to allow (one per line). Currently supported by Copilot CLI, Claude CLI, Qwen Code, and OpenCode; Qwen is inline and OpenCode uses OPENCODE_CONFIG_CONTENT."
                      className="flex-1 min-h-0"
                      setAsDefaultButton={
                        <SetAsDefaultButton
                          property={`${PROMPT_PROPERTIES.TOOL_PERMISSIONS}.allowedTools`}
                          show={
                            JSON.stringify(effectiveAllowedTools) !==
                            JSON.stringify(
                              globalSettings.toolPermissions.allowedTools ?? []
                            )
                          }
                          onSetDefault={() =>
                            handleSetAsDefault(
                              PROMPT_PROPERTIES.TOOL_PERMISSIONS,
                              {
                                ...(workflowProperties.toolPermissions ?? {}),
                                allowedTools: effectiveAllowedTools,
                                deniedTools: effectiveDeniedTools,
                              }
                            )
                          }
                        />
                      }
                    >
                      <PermissionListEditor
                        id="settings-allowed-tools"
                        aria-label="Allowed Tools"
                        value={allowedToolsInput}
                        onChange={setAllowedToolsInput}
                        onBlur={(allowedTools) =>
                          handleToolPermissionsChange({
                            ...(toolPerms || {}),
                            allowedTools,
                            deniedTools: deniedToolsInput,
                          })
                        }
                        disabled={!permissionModeAllowsAllowedTools(permMode)}
                        aria-describedby={
                          allowedFieldDiagnostics.length > 0
                            ? "settings-allowed-tools-diagnostic"
                            : undefined
                        }
                        placeholder={"read\nglob\ngrep"}
                        fontSize="0.75rem"
                        className={`flex-1 min-h-[60px] w-full text-xs bg-input-bg text-input-fg border ${fieldValidationBorderClass(allowedFieldDiagnostics)} rounded-sm focus:outline-hidden focus:border-focus-border font-mono${
                          !permissionModeAllowsAllowedTools(permMode)
                            ? " opacity-50 cursor-not-allowed"
                            : ""
                        }`}
                      />
                      <FieldDiagnostic
                        id="settings-allowed-tools-diagnostic"
                        diagnostics={
                          allowedAggregate
                            ? [allowedAggregate]
                            : allowedDiagnostics.map((diagnostic) =>
                                toFieldDiagnostic(
                                  diagnostic,
                                  formatCompatibilitySource(
                                    diagnostic.sourceTier
                                  )
                                )
                              )
                        }
                      />
                    </FormField>

                    <FormField
                      label="Denied Tools"
                      schemaPath="toolPermissions.deniedTools"
                      description="Tool patterns to deny (one per line, takes precedence over allow list). Codex and Antigravity do not enforce these lists."
                      className="flex-1 min-h-0"
                      setAsDefaultButton={
                        <SetAsDefaultButton
                          property={`${PROMPT_PROPERTIES.TOOL_PERMISSIONS}.deniedTools`}
                          show={
                            JSON.stringify(effectiveDeniedTools) !==
                            JSON.stringify(
                              globalSettings.toolPermissions.deniedTools ?? []
                            )
                          }
                          onSetDefault={() =>
                            handleSetAsDefault(
                              PROMPT_PROPERTIES.TOOL_PERMISSIONS,
                              {
                                ...(workflowProperties.toolPermissions ?? {}),
                                allowedTools: effectiveAllowedTools,
                                deniedTools: effectiveDeniedTools,
                              }
                            )
                          }
                        />
                      }
                    >
                      <PermissionListEditor
                        id="settings-denied-tools"
                        aria-label="Denied Tools"
                        value={deniedToolsInput}
                        onChange={setDeniedToolsInput}
                        onBlur={(deniedTools) =>
                          handleToolPermissionsChange({
                            ...(toolPerms || {}),
                            allowedTools: allowedToolsInput,
                            deniedTools,
                          })
                        }
                        disabled={
                          permMode === PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL ||
                          permMode === PERMISSION_MODES.NONE
                        }
                        aria-describedby={
                          deniedFieldDiagnostics.length > 0
                            ? "settings-denied-tools-diagnostic"
                            : undefined
                        }
                        placeholder={"shell(rm:*)\nwrite"}
                        fontSize="0.75rem"
                        className={`flex-1 min-h-[60px] w-full text-xs bg-input-bg text-input-fg border ${fieldValidationBorderClass(deniedFieldDiagnostics)} rounded-sm focus:outline-hidden focus:border-focus-border font-mono${
                          permMode === PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL ||
                          permMode === PERMISSION_MODES.NONE
                            ? " opacity-50 cursor-not-allowed"
                            : ""
                        }`}
                      />
                      <FieldDiagnostic
                        id="settings-denied-tools-diagnostic"
                        diagnostics={
                          deniedAggregate
                            ? [deniedAggregate]
                            : deniedDiagnostics.map((diagnostic) =>
                                toFieldDiagnostic(
                                  diagnostic,
                                  formatCompatibilitySource(
                                    diagnostic.sourceTier
                                  )
                                )
                              )
                        }
                      />
                    </FormField>
                  </div>
                </PropertyGroup>
              </div>
            </div>
          )}

          {activePage === DRAWER_PAGES.HOOKS && (
            <HooksEditor
              schemaPath="hooks"
              value={effectiveHooks}
              onChange={handleHooksChange}
              showDefault={false}
              diagnostics={hookDiagnostics}
            />
          )}
        </div>
      </div>

      {/* Tab Bar */}
      <DrawerTabBar
        activeTab={activePage}
        onTabChange={setActivePage}
        ariaLabel="Workflow properties"
        harnessId={effectiveHarness as HarnessId}
        isNarrow={isNarrow}
        tabOverrides={tabOverrides}
      />
    </div>
  );
};

WorkflowPropertiesPanelInner.displayName = "WorkflowPropertiesPanel";

const EMPTY_STEP_PRESETS: Readonly<Record<string, StepPreset>> = {};

export const WorkflowPropertiesPanel = React.memo(WorkflowPropertiesPanelInner);
