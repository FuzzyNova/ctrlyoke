import { useConditionPresetPicker } from "@hooks/useConditionPresetPicker";
import { isStandalone } from "@hooks/useVsCodeApi";
import { useShallow } from "zustand/react/shallow";
import React, {
  useCallback,
  useRef,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useEditorStore } from "../../store/editorStore";
import { registerInlineEditorDraftHandlers } from "@utils/inlineUndoStash";
import { stepEditorInlineDraftHandlers } from "@utils/inlineWrapperEditor";
import type { PropertyValues } from "../../store/editorStore";
import {
  useWorkflowStore,
  isStepContentEqual,
  type WorkflowStep,
} from "../../store/workflowStore";
import { useUiStore } from "../../store/uiStore";
import { useSettingsStore } from "../../store/settingsStore";
import { usePropertiesTabOverrides } from "../../hooks/usePropertiesTabOverrides";
import { useCompatibilityDiagnostics } from "../../hooks/useCompatibilityDiagnostics";
import { savePresetEditorEdit } from "@utils/presetEditor";
import {
  editorStepPresetsPatchFields,
  stepPresetsPatchFields,
} from "@utils/stepSavePresets";
import { useStepPresetWriteContext } from "@hooks/useStepPresetWriteContext";
import { stepPresetTargetDisabledReason } from "@utils/saveStepPreset";
import {
  useEditorConditionCatalog,
  useEditorResolvableConditions,
} from "../../hooks/useEditorConditionCatalog";
import { useRunDispatchTargets } from "../../hooks/useRunDispatchTargets";
import {
  useIsEditableRunModeFrame,
  useIsRootRunExecuting,
  useIsViewingInlineProjection,
} from "../../hooks/useIsViewingInlineProjection";
import { sendEditorDraftAsSteer } from "../../utils/sendEditorSteer";
import { confirmAttachmentsReady } from "@utils/pendingAttachments";
import { clearEditorAfterDispatch } from "@utils/editorDraftDispatch";
import type { RecentPromptsMenuOptions } from "@utils/editorEditMenuItems";
import { usePromptHistoryStore } from "@store/promptHistoryStore";
import {
  knownDrawerPageOrDefault,
  type DrawerPage,
} from "../../types/drawerPages";
import type { HarnessId } from "../../types/messages";
import { getVsCodeApi } from "../../hooks/useVsCodeApi";
import { useIsMobile } from "@hooks/useMediaQuery";
import { defineWorkflowVariable } from "@utils/workflowVars";
import { CodeMirrorEditor } from "./CodeMirrorEditor";
import { PromptPropertiesDrawer } from "./PromptPropertiesDrawer";
import { StepColorField } from "./StepColorField";
import { EditorFooter } from "./EditorFooter";
import { ScriptConditionEditor } from "../shared/ScriptConditionEditor";
import { ConditionSourceSelect } from "../shared/ConditionSourceSelect";
import { PresetReferenceSummary } from "../shared/PresetReferenceSummary";
import { CONDITION_SOURCE_KINDS } from "@utils/conditionPresetUi";
import {
  getStepDraftContent,
  isPromptEditorStepType,
  isScriptEditorStepType,
  isSubWorkflowEditorStepType,
} from "@utils/stepDraftContent";
import type { ScriptConditionValue } from "../shared/ScriptConditionEditor";
import {
  CustomSelect,
  ErrorBehaviorEditor,
  SecretGrantsEditor,
} from "../shared";
import type { ErrorBehavior } from "@root/types/CtrlYokeTypes";
import {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  STEP_STATUS,
  FINAL_STEP_PHASES,
  ACTION_TYPES,
  EDITOR_TARGET_KINDS,
  EDITOR_PLACEHOLDER_TEXT,
  CONDITION_ACTIONS,
  DEFAULT_COMPARE_SOURCE,
  DEFAULT_SCRIPT_OPERATOR,
  PROMPT_FILE_CONVERSION_TIMEOUT_MS,
} from "../../types/messages";
import {
  CONDITION_USE_SITES,
  KEYBOARD_KEYS,
  STEP_TYPES,
  PROMPT_PROPERTIES,
  PROMPT_DIAGNOSTIC_FIELDS,
  PROMPT_INPUT_CAPABILITY_KEYS,
  PROPERTY_EDITOR_MODES,
  STEP_COLOR_MODES,
  USER_FEEDBACK_SEVERITY,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  STEER_ORIGIN_KINDS,
  INLINE_PROJECTION_UI_TEXT,
} from "@root/types/DashboardConstants";
import type { ExecutePromptErrorMessage } from "@root/types/WebviewMessageTypes";
import { looksLikeFilePath } from "@root/utils/promptPathUtils";
import { getDictionaryUris } from "@utils/dictionaryUris";
import {
  getStepKindLabel,
  isExecutionBusy,
  executionActiveTitle,
  isWorkflowRunning,
} from "../../utils/status";
import { postWorkflowDefinitionMutation } from "../../utils/workflowMutation";
import { getPriorContextStepCount } from "@utils/parallelGroups";
import { notifyUser, showWebviewToast } from "@utils/notifyUser";
import { generateWorkflowNameFromPrompt } from "@root/utils/workflowNaming";
import {
  diagnosticsForHookEvents,
  diagnosticsForMcpFiltering,
  diagnosticsForPermissions,
  toFieldDiagnostic,
} from "@utils/compatibilityDiagnostics";
import { FieldDiagnostic } from "../shared/FieldDiagnostic";

import { buildPropertyUpdateValues } from "@utils/promptPropertyValues";
import { getScriptStepUpdateFromEditor } from "@utils/scriptStepProperties";
import {
  getSubWorkflowEditorWorkflow,
  getSubWorkflowInlineCopyChange,
  getSubWorkflowNewStepInlineCopy,
  getSubWorkflowStepUpdateFromEditor,
} from "@utils/subWorkflowStepProperties";
import {
  SubWorkflowFormBar,
  SubWorkflowStepFields,
} from "./SubWorkflowStepFields";
import { Icon } from "../shared/Icon";
import { formatSteerShortcut } from "@utils/platform";
import { useEditedLinkedStep } from "@hooks/useEditedLinkedStep";
import {
  linkedExecuteUpdate,
  saveLinkedStepDisplay,
} from "@utils/linkedStepEditor";

interface StepEditorProps {
  /** When true, the editor is in CLI watch mode — all editing is disabled. */
  isExternallyManaged?: boolean;
  isBulkMode?: boolean;
  bulkPlaceholder?: string;
  canBulkUpdate?: boolean;
  bulkUpdateDisabledReason?: string;
  canBulkEditPromptProperties?: boolean;
  bulkPropertyDisabledReason?: string;
  bulkHarnessOptionsDisabled?: boolean;
  externalReadOnlyLabel?: string;
  /** Supplies the header action without moving its state out of the editor. */
  onPromptFileActionChange?: (action: PromptFileAction | null) => void;
  /**
   * Reports the resolved prompt text of a file-reference prompt (null when the
   * prompt is not a file reference or the file has not resolved), so the
   * header can count the tokens execution actually sends.
   */
  onPromptFileContentChange?: (content: string | null) => void;
}

function includeEmptyPromptNameClear(
  clearProperties: string[],
  promptName: string
): string[] {
  if (promptName.trim() || clearProperties.includes("name")) {
    return clearProperties;
  }
  return [...clearProperties, "name"];
}

/**
 * Whether this webview document has already restored the persisted draft.
 * Module scope, not a ref: it must outlive StepEditor remounts.
 */
let persistedDraftRestored = false;

/** Module-level so the editor's menu callback keeps a stable dependency. */
const RECENT_PROMPTS_MENU: RecentPromptsMenuOptions = {
  getEntries: () => usePromptHistoryStore.getState().entries,
  onLoad: (text) => useEditorStore.getState().loadRecentPrompt(text),
};

function ignoreBulkEditorChange(_value: string): void {
  // The read-only bulk editor displays an empty document without changing the
  // single-step draft that will be restored when the selection clears.
}

export interface PromptFileAction {
  icon: "file-symlink-file" | "go-to-file";
  tooltip: string;
  disabled: boolean;
  onClick: () => void;
}

function isOnlyColorChange(
  original: WorkflowStep | null,
  submitted: WorkflowStep
): boolean {
  if (!original || original.color === submitted.color) return false;
  const { color: _originalColor, ...originalWithoutColor } = original;
  const { color: _submittedColor, ...submittedWithoutColor } = submitted;
  return isStepContentEqual(
    originalWithoutColor as WorkflowStep,
    submittedWithoutColor as WorkflowStep
  );
}

/**
 * StepEditor - Main prompt editing component
 *
 * Features:
 * - CodeMirror editor with spell checking and autocomplete
 * - Properties drawer (slide-up panel)
 * - EditorFooter with token count and action buttons
 * - Mode-aware actions (New vs Edit mode)
 * - State persistence to VS Code webview state
 */
export const StepEditor: React.FC<StepEditorProps> = ({
  isExternallyManaged = false,
  isBulkMode = false,
  bulkPlaceholder,
  canBulkUpdate = true,
  bulkUpdateDisabledReason,
  canBulkEditPromptProperties = false,
  bulkPropertyDisabledReason,
  bulkHarnessOptionsDisabled = false,
  externalReadOnlyLabel,
  onPromptFileActionChange,
  onPromptFileContentChange,
}) => {
  useEffect(() => {
    registerInlineEditorDraftHandlers(stepEditorInlineDraftHandlers);
    return () => registerInlineEditorDraftHandlers(null);
  }, []);

  const {
    selectionTarget,
    multiSelection,
    bulkPatch,
    promptText,
    promptName,
    setPromptText,
    setProperty,
    properties,
    cancelEdit,
    saveToVsCodeState,
    restoreFromVsCodeState,
    hasActiveQueue,
    stepType,
    stepEnabled,
    scriptCommand,
    scriptUse,
    scriptParams,
    scriptTimeoutSec,
    scriptOnPass,
    scriptOnFail,
    scriptCompareSource,
    scriptOperator,
    scriptExpected,
    scriptIgnoreCase,
    scriptEnv,
    scriptExecutionMode,
    scriptShell,
    subWorkflowPath,
    subWorkflowInline,
    originalPromptData,
    setScriptCommand,
    setStepType,
    setScriptTimeoutSec,
    setScriptOnPass,
    setScriptOnFail,
    setScriptCompareSource,
    setScriptOperator,
    setScriptExpected,
    setScriptIgnoreCase,
    setScriptEnv,
    setScriptExecutionMode,
    setScriptShell,
    pendingPromptEditorInserts,
    consumePromptEditorInsert,
    pendingPromptEditorFocus,
    consumePromptEditorFocus,
  } = useEditorStore();
  /** What stands for the script: a reference step's preset name, or its command. */
  const scriptContent = (scriptUse ?? scriptCommand).trim();

  const {
    steps: prompts,
    fileName,
    workflowName,
    executionState,
    currentStep,
    finalStepStatus,
    finalStep,
    schemaWarnings,
    parallelGroups,
  } = useWorkflowStore(
    useShallow((state) => ({
      steps: state.steps,
      fileName: state.fileName,
      workflowName: state.workflowName,
      executionState: state.executionState,
      currentStep: state.currentStep,
      finalStepStatus: state.finalStepStatus,
      finalStep: state.finalStep,
      schemaWarnings: state.schemaWarnings,
      parallelGroups: state.parallelGroups,
    }))
  );
  const {
    promptPropertiesDrawerOpen,
    togglePromptPropertiesDrawer,
    closePromptPropertiesDrawer,
    activeWorkflowId,
  } = useUiStore();
  useSettingsStore(); // Keep store initialized for reactive updates
  const { globalSettings, workflowProperties } = useSettingsStore();
  const conditionCatalog = useEditorConditionCatalog();
  const resolvableConditions = useEditorResolvableConditions();
  const conditionPicker = useConditionPresetPicker();
  const runDispatchTargets = useRunDispatchTargets(activeWorkflowId);
  const viewingInlineProjection = useIsViewingInlineProjection();
  // A joined child's run-mode frame serves Run (append and continue the
  // child); every other projection refuses it.
  const isEditableRunModeFrame = useIsEditableRunModeFrame();
  const isInlineProjection = viewingInlineProjection && !isEditableRunModeFrame;
  // The host refuses to continue a child while its root executes, so Run goes
  // off (Queue stays open) with the running-run tooltip.
  const rootRunExecuting = useIsRootRunExecuting();
  const runBlockedReason =
    isEditableRunModeFrame && rootRunExecuting
      ? executionActiveTitle(INLINE_PROJECTION_UI_TEXT.ROOT_RUN_TARGET)
      : undefined;

  // ── Drawer tab state (lifted from PromptPropertiesDrawer for footer tab bar) ─────
  // Persisted in uiStore so reopening the drawer restores the last-viewed tab.
  const storedDrawerPage = useUiStore((s) => s.promptPropertiesActivePage);
  const setDrawerActivePage = useUiStore(
    (s) => s.setPromptPropertiesActivePage
  );
  const drawerActivePage = knownDrawerPageOrDefault(storedDrawerPage);
  const handleCompatibilityReview = useCallback(
    (page: DrawerPage, focusId: string) => {
      setDrawerActivePage(page);
      window.requestAnimationFrame(() => {
        document.getElementById(focusId)?.focus();
      });
    },
    [setDrawerActivePage]
  );

  const drawerCurrentHarness = (properties.harness ??
    workflowProperties.harness ??
    globalSettings.harness) as HarnessId;
  const promptCompatibility = useCompatibilityDiagnostics({
    promptProperties: properties,
    promptTarget: selectionTarget,
  });
  const hookCompatibilityDiagnostics = diagnosticsForHookEvents(
    promptCompatibility.diagnostics
  );
  const mcpCompatibilityDiagnostics = diagnosticsForMcpFiltering(
    promptCompatibility.diagnostics
  );
  const permissionCompatibilityDiagnostics = diagnosticsForPermissions(
    promptCompatibility.diagnostics
  );
  const imageCompatibilityDiagnostics = promptCompatibility.diagnostics
    .filter(
      (diagnostic) =>
        diagnostic.capability === PROMPT_INPUT_CAPABILITY_KEYS.IMAGES
    )
    .map((diagnostic) => toFieldDiagnostic(diagnostic));

  const drawerTabOverrides = usePropertiesTabOverrides(
    workflowProperties,
    globalSettings,
    properties,
    permissionCompatibilityDiagnostics.length > 0,
    hookCompatibilityDiagnostics.length > 0,
    mcpCompatibilityDiagnostics.length > 0
  );

  const vscode = getVsCodeApi();
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const validateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const validationSeqRef = useRef(0);
  const validationTargetRef = useRef("");
  const conversionSeqRef = useRef(0);
  const conversionRequestsRef = useRef(
    new Map<
      number,
      { originalText: string; timeoutId: ReturnType<typeof setTimeout> | null }
    >()
  );
  const promptTextRef = useRef(promptText);
  promptTextRef.current = promptText;
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const initializedRef = useRef(false);

  const [fileRefValidation, setFileRefValidation] = useState<{
    target: string;
    exists: boolean;
    isEmpty: boolean;
    resolvedPath?: string;
    content?: string;
  } | null>(null);
  const [fileRefValidationPending, setFileRefValidationPending] =
    useState(false);
  const [isPromptFileConversionBusy, setIsPromptFileConversionBusy] =
    useState(false);

  const linkedContentLocked = useEditedLinkedStep()?.contentLocked === true;
  const isEditMode = selectionTarget.kind !== EDITOR_TARGET_KINDS.NEW_PROMPT;
  const isPresetTarget = selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET;
  const presetWriteContext = useStepPresetWriteContext();
  const presetSaveBlockedReason =
    selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET
      ? stepPresetTargetDisabledReason(
          selectionTarget.source,
          presetWriteContext
        )
      : undefined;
  const isFinalStep = selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP;
  // An inline workflow step (D13) is not edited here: its definition opens in
  // its own projection, so Workflow mode never shows the prompt or script editor.
  const isSubWorkflowMode = isSubWorkflowEditorStepType(stepType);
  const isScriptMode = isScriptEditorStepType(stepType);
  const isPromptMode = isPromptEditorStepType(stepType);
  const inheritedScriptSecrets =
    workflowProperties.secrets !== undefined
      ? (workflowProperties.secrets ?? [])
      : (globalSettings.secrets ?? []);
  const scriptErrorBehaviorMode =
    properties.errorBehavior === undefined
      ? PROPERTY_EDITOR_MODES.INHERIT
      : PROPERTY_EDITOR_MODES.CUSTOM;
  const scriptErrorBehaviorOptions = [
    { value: PROPERTY_EDITOR_MODES.INHERIT, label: "Inherit" },
    { value: PROPERTY_EDITOR_MODES.CUSTOM, label: "Custom" },
  ];
  const isFileRef = looksLikeFilePath(promptText.trim(), {
    allowWorkspaceFolderPrefix: globalSettings.isMultiRoot,
  });

  // Number of steps that precede this prompt — used by prior-context lint,
  // previews, and attachment token counts. Group members share the runtime
  // boundary at the group's start so sibling outputs are excluded.
  const stepCount =
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? getPriorContextStepCount(parallelGroups, selectionTarget.index)
      : prompts.length;
  const hasFinalStep = finalStep !== null;
  const effectivePreCondition =
    properties.preCondition !== undefined
      ? properties.preCondition
      : workflowProperties.preCondition !== undefined
        ? workflowProperties.preCondition
        : globalSettings.defaultPreCondition;
  const hasPreCondition = effectivePreCondition != null;
  const workflowCompletionContext = {
    stepNames: prompts
      .slice(
        0,
        selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
          ? stepCount
          : prompts.length
      )
      .map((step) => step.name),
    vars: workflowProperties.vars ?? {},
    field: PROMPT_DIAGNOSTIC_FIELDS.PROMPT,
    hasPreCondition,
    stepCount,
    hasFinalStep,
  };
  const isMobile = useIsMobile();
  const revealWorkflowVariable = useCallback(
    (name: string) =>
      useUiStore.getState().revealWorkflowVariable(name, { mobile: isMobile }),
    [isMobile]
  );
  // Adds the variable with an empty value, then reveals its row so the author
  // types the value next.
  const defineAndRevealWorkflowVariable = useCallback(
    (name: string) => {
      defineWorkflowVariable(vscode, name);
      revealWorkflowVariable(name);
    },
    [revealWorkflowVariable, vscode]
  );
  const isRunning = isWorkflowRunning(executionState);
  const selectedPromptStatus =
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? (prompts[selectionTarget.index] as any)?.status
      : selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? finalStepStatus
        : null;
  const isPromptCompleted = selectedPromptStatus === STEP_STATUS.COMPLETED;
  // Update button: disabled when prompt is currently being sent (SENT or RUNNING)
  const isPromptBeingSent =
    selectedPromptStatus === STEP_STATUS.SENT ||
    selectedPromptStatus === STEP_STATUS.RUNNING;
  const isPromptExecutionLocked =
    isPromptBeingSent || (isRunning && !isPromptCompleted);
  const pendingPromptEditorInsert = pendingPromptEditorInserts[0] ?? null;

  const { affUri, dicUri } = getDictionaryUris();

  // Restore the persisted new-step draft once per webview document. The editor
  // unmounts while collapsed, and by the time it remounts the store already
  // holds the live draft (e.g. a Reply to Step started from the collapsed
  // state), which the older persisted copy would otherwise overwrite.
  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      if (
        !persistedDraftRestored &&
        selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT
      ) {
        restoreFromVsCodeState(vscode);
      }
      persistedDraftRestored = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Run only once on mount

  // Check if there are pending prompts in the queue
  const hasPendingPrompts = useCallback(() => {
    if (prompts.length === 0) return false;

    for (let i = currentStep; i < prompts.length; i++) {
      if ((prompts[i] as any)?.status === STEP_STATUS.PENDING) {
        return true;
      }
    }
    return false;
  }, [prompts, currentStep]);

  // Debounced save to VS Code state on every content change
  // Mirrors old editor-manager.js: saveEditorState() called on every onChange, input, change event
  useEffect(() => {
    if (selectionTarget.kind !== EDITOR_TARGET_KINDS.NEW_PROMPT) return;

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    saveTimeoutRef.current = setTimeout(() => {
      saveToVsCodeState(vscode);
    }, 500);

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [
    promptText,
    promptName,
    properties,
    selectionTarget,
    saveToVsCodeState,
    vscode,
  ]);

  // Flush pending save on close/unload so state survives VS Code restart
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      if (selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT) {
        saveToVsCodeState(vscode);
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [selectionTarget, saveToVsCodeState, vscode]);

  // Close drawer on ESC key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === KEYBOARD_KEYS.ESCAPE && promptPropertiesDrawerOpen) {
        closePromptPropertiesDrawer();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [promptPropertiesDrawerOpen, closePromptPropertiesDrawer]);

  const getPropertyValues = useCallback(
    (includeNullsForDefaults = false) =>
      buildPropertyUpdateValues(properties, {
        includeNullsForDefaults,
        promptText,
        enabled: stepEnabled,
      }),
    [properties, promptText, stepEnabled]
  );

  // A silent request refreshes an already-resolved target's content without
  // flipping the badge and file action back to their pending state.
  const validateFileRef = useCallback(
    (target: string, silent = false) => {
      const seq = ++validationSeqRef.current;
      if (!silent) setFileRefValidationPending(true);
      vscode.postMessage({
        type: MESSAGE_TYPES.VALIDATE_FILE_REF,
        filePath: target,
        seq,
      });
    },
    [vscode]
  );

  // Validate file-ref paths after editing, then keep missing/empty targets
  // fresh while the user edits the opened file.
  useEffect(() => {
    const target = promptText.trim();
    validationTargetRef.current = isFileRef ? target : "";
    validationSeqRef.current += 1; // expire replies for the previous target

    if (validateTimeoutRef.current) {
      clearTimeout(validateTimeoutRef.current);
      validateTimeoutRef.current = null;
    }

    if (!isFileRef) {
      setFileRefValidation(null);
      setFileRefValidationPending(false);
      return;
    }

    setFileRefValidation(null);
    setFileRefValidationPending(true);
    validateTimeoutRef.current = setTimeout(() => {
      validateFileRef(target);
    }, 400);

    return () => {
      if (validateTimeoutRef.current) {
        clearTimeout(validateTimeoutRef.current);
        validateTimeoutRef.current = null;
      }
    };
  }, [isFileRef, promptText, validateFileRef]);

  // Listen for addressed FILE_REF_VALIDATION responses. A response is valid
  // only for the latest request and the current editor target.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      if (message?.type !== MESSAGE_TYPES.FILE_REF_VALIDATION) return;
      if (
        message.seq !== validationSeqRef.current ||
        message.filePath?.trim() !== validationTargetRef.current
      ) {
        return;
      }

      setFileRefValidationPending(false);
      setFileRefValidation({
        target: validationTargetRef.current,
        exists: message.exists === true,
        isEmpty: message.isEmpty === true,
        resolvedPath:
          typeof message.resolvedPath === "string"
            ? message.resolvedPath
            : undefined,
        content:
          typeof message.content === "string" ? message.content : undefined,
      });
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const revalidateMissingOrEmptyFileRef = useCallback(() => {
    if (
      !isFileRef ||
      fileRefValidationPending ||
      !fileRefValidation ||
      (fileRefValidation.exists && !fileRefValidation.isEmpty)
    ) {
      return;
    }
    const target = promptText.trim();
    if (target === validationTargetRef.current) {
      validateFileRef(target);
    }
  }, [
    fileRefValidation,
    fileRefValidationPending,
    isFileRef,
    promptText,
    validateFileRef,
  ]);

  useEffect(() => {
    if (
      !isFileRef ||
      fileRefValidationPending ||
      !fileRefValidation ||
      (fileRefValidation.exists && !fileRefValidation.isEmpty)
    ) {
      return;
    }

    const pollId = setInterval(revalidateMissingOrEmptyFileRef, 3_000);
    window.addEventListener("focus", revalidateMissingOrEmptyFileRef);
    return () => {
      clearInterval(pollId);
      window.removeEventListener("focus", revalidateMissingOrEmptyFileRef);
    };
  }, [
    fileRefValidation,
    fileRefValidationPending,
    isFileRef,
    revalidateMissingOrEmptyFileRef,
  ]);

  // A resolved file can still be edited elsewhere; refresh its content (and so
  // the header token count) when the user comes back to the dashboard.
  useEffect(() => {
    if (!isFileRef || fileRefValidationPending || !fileRefValidation?.exists) {
      return;
    }
    const refreshResolvedFileRef = () => {
      const target = promptText.trim();
      if (target === validationTargetRef.current) validateFileRef(target, true);
    };
    window.addEventListener("focus", refreshResolvedFileRef);
    return () => window.removeEventListener("focus", refreshResolvedFileRef);
  }, [
    fileRefValidation?.exists,
    fileRefValidationPending,
    isFileRef,
    promptText,
    validateFileRef,
  ]);

  const promptFileContent =
    isPromptMode && isFileRef && fileRefValidation?.exists
      ? (fileRefValidation.content ?? null)
      : null;
  useEffect(() => {
    onPromptFileContentChange?.(promptFileContent);
  }, [onPromptFileContentChange, promptFileContent]);
  useEffect(
    () => () => onPromptFileContentChange?.(null),
    [onPromptFileContentChange]
  );

  const persistPromptFileReference = useCallback(
    (reference: string) => {
      if (selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT) return;
      if (!isPromptMode) return;

      const { properties: propertyValues, clearProperties } =
        getPropertyValues(true);
      if (selectionTarget.kind === FINAL_STEP_PHASES.QUEUE) {
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_PROMPT,
          index: selectionTarget.index,
          text: reference,
          properties: propertyValues,
          clearProperties,
          promptName: promptName.trim(),
          ...(isPromptCompleted && { rewindCompletedStep: true }),
          ...editorStepPresetsPatchFields(),
        });
      } else if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
          finalStep: {
            ...propertyValues,
            ...(promptName.trim() ? { name: promptName.trim() } : {}),
            prompt: reference,
          },
          clearProperties: includeEmptyPromptNameClear(
            clearProperties,
            promptName
          ),
          ...editorStepPresetsPatchFields(),
        });
      }
    },
    [
      isPromptMode,
      getPropertyValues,
      isPromptCompleted,
      promptName,
      selectionTarget,
      vscode,
    ]
  );

  const openPromptFile = useCallback(() => {
    if (
      !isFileRef ||
      fileRefValidationPending ||
      !fileRefValidation?.exists ||
      !fileRefValidation.resolvedPath
    ) {
      return;
    }
    vscode.postMessage({
      type: MESSAGE_TYPES.OPEN_PROMPT_FILE,
      path: fileRefValidation.resolvedPath,
    });
  }, [fileRefValidation, fileRefValidationPending, isFileRef, vscode]);

  const convertPromptToFile = useCallback(() => {
    if (
      !isPromptMode ||
      isFileRef ||
      isPresetTarget ||
      isExternallyManaged ||
      isPromptExecutionLocked ||
      isPromptFileConversionBusy ||
      !confirmAttachmentsReady(promptText)
    ) {
      return;
    }

    const seq = ++conversionSeqRef.current;
    setIsPromptFileConversionBusy(true);
    const request = {
      originalText: promptText,
      timeoutId: null as ReturnType<typeof setTimeout> | null,
    };
    request.timeoutId = setTimeout(() => {
      request.timeoutId = null;
      setIsPromptFileConversionBusy(false);
      notifyUser(
        "Still waiting for the prompt file to be created",
        USER_FEEDBACK_SEVERITY.INFO
      );
    }, PROMPT_FILE_CONVERSION_TIMEOUT_MS);
    conversionRequestsRef.current.set(seq, request);

    vscode.postMessage({
      type: MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE,
      seq,
      text: promptText,
      ...(promptName.trim() ? { suggestedName: promptName.trim() } : {}),
    });
  }, [
    isPromptMode,
    isPresetTarget,
    isExternallyManaged,
    isFileRef,
    isPromptExecutionLocked,
    isPromptFileConversionBusy,
    promptName,
    promptText,
    vscode,
  ]);

  // Reconcile conversion replies only with the request that is still active.
  // The editor is deliberately unchanged until a successful reply arrives.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      if (message?.type !== MESSAGE_TYPES.PROMPT_FILE_CREATED) return;
      const request = conversionRequestsRef.current.get(message.seq);
      if (!request) return;
      conversionRequestsRef.current.delete(message.seq);
      if (request.timeoutId) clearTimeout(request.timeoutId);
      if (message.seq === conversionSeqRef.current)
        setIsPromptFileConversionBusy(false);

      if (typeof message.error === "string" || !message.reference) {
        notifyUser(
          message.error || "Failed to convert prompt to a file",
          USER_FEEDBACK_SEVERITY.ERROR
        );
        return;
      }
      if (typeof message.resolvedPath !== "string") {
        notifyUser(
          "Prompt file conversion returned no resolved path",
          USER_FEEDBACK_SEVERITY.ERROR
        );
        return;
      }

      // A step that became a workflow step meanwhile keeps its text: its
      // wrapped prompt cannot be written as a prompt-file step.
      if (isPromptMode && promptTextRef.current === request.originalText) {
        setPromptText(message.reference);
        persistPromptFileReference(message.reference);
      } else {
        notifyUser(
          `Prompt file created at ${message.reference}; the editor changed while it was being created`,
          USER_FEEDBACK_SEVERITY.INFO
        );
      }
      vscode.postMessage({
        type: MESSAGE_TYPES.OPEN_PROMPT_FILE,
        path: message.resolvedPath,
      });
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [isPromptMode, persistPromptFileReference, setPromptText, vscode]);

  useEffect(() => {
    const conversionRequests = conversionRequestsRef.current;
    return () => {
      conversionSeqRef.current = 0;
      for (const request of conversionRequests.values()) {
        if (request.timeoutId) clearTimeout(request.timeoutId);
      }
      conversionRequests.clear();
    };
  }, []);

  const promptFileAction = useMemo<PromptFileAction | null>(() => {
    if (!isPromptMode) return null;
    if (isFileRef) {
      return {
        icon: "go-to-file",
        tooltip: "Open prompt file",
        disabled:
          fileRefValidationPending !== false ||
          !fileRefValidation?.exists ||
          !fileRefValidation.resolvedPath ||
          isPromptExecutionLocked,
        onClick: openPromptFile,
      };
    }
    return {
      icon: "file-symlink-file",
      tooltip: isPresetTarget
        ? "A preset's prompt cannot be converted to a file"
        : promptText.trim().length > 0
          ? "Convert to prompt file"
          : "Write this prompt in a file",
      disabled:
        isPresetTarget || isPromptExecutionLocked || isPromptFileConversionBusy,
      onClick: convertPromptToFile,
    };
  }, [
    isPromptMode,
    isPresetTarget,
    convertPromptToFile,
    fileRefValidation,
    fileRefValidationPending,
    isFileRef,
    isPromptExecutionLocked,
    isPromptFileConversionBusy,
    openPromptFile,
    promptText,
  ]);

  useEffect(() => {
    onPromptFileActionChange?.(promptFileAction);
    return () => onPromptFileActionChange?.(null);
  }, [onPromptFileActionChange, promptFileAction]);

  // Ref to hold the last submitted text so we can restore it on failure
  const lastSubmittedTextRef = useRef<string>("");
  const pendingNewWorkflowToastRef = useRef<{
    previousWorkflowId: string;
    previousWorkflowName: string;
    newWorkflowName: string;
  } | null>(null);

  // Listen for EXECUTE_PROMPT_ERROR and restore the editor if the submission failed
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === MESSAGE_TYPES.EXECUTE_PROMPT_ERROR) {
        pendingNewWorkflowToastRef.current = null;
        const { origin } = event.data as ExecutePromptErrorMessage;
        if (origin?.kind === STEER_ORIGIN_KINDS.QUEUED_STEP) {
          const keptDraftKind = useEditorStore
            .getState()
            .moveStepToNewStepDraft(origin.stepIndex, origin.step, false);
          if (keptDraftKind !== undefined) {
            notifyUser(
              `Your ${getStepKindLabel(keptDraftKind).toLowerCase()} draft is still in the editor. The steered prompt was saved in Recent Prompts.`,
              USER_FEEDBACK_SEVERITY.INFO
            );
          }
          return;
        }
        const restored =
          (event.data.text as string) || lastSubmittedTextRef.current;
        if (restored) {
          setPromptText(restored);
        }
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [setPromptText]);

  // The new-workflow route changes the calling client's view only after the
  // new instance has been seeded successfully. Use that announcement as the
  // success signal so rejected dispatches never produce a confirmation toast.
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const pending = pendingNewWorkflowToastRef.current;
      const message = event.data;
      if (
        !pending ||
        message?.type !== MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED ||
        message.workflowId === pending.previousWorkflowId
      ) {
        return;
      }

      pendingNewWorkflowToastRef.current = null;
      showWebviewToast(
        `Started '${pending.newWorkflowName}' — '${pending.previousWorkflowName}' is still running`,
        USER_FEEDBACK_SEVERITY.INFO,
        {
          action: {
            label: "Switch back",
            onClick: () =>
              vscode.postMessage({
                type: MESSAGE_TYPES.SWITCH_WORKFLOW,
                workflowId: pending.previousWorkflowId,
              }),
          },
        }
      );
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [vscode]);

  // The script step's property payload. Every dispatch destination sends the
  // identical set, so it is built once here — a second copy drifts the moment
  // one path gains a script property and the other does not.
  // Read at call time from the store, which holds every field it is built from.
  const buildScriptUpdate = useCallback(
    () => getScriptStepUpdateFromEditor(useEditorStore.getState()),
    []
  );

  // The sub-workflow step's property payload, shared by every dispatch
  // destination and the preview for the same reason as the script one
  // above. A path travels as the message's `text`; an inline definition as
  // `properties.workflow`. Read at call time from the store, which holds
  // every field it is built from.
  const buildSubWorkflowUpdate = useCallback(
    () => getSubWorkflowStepUpdateFromEditor(useEditorStore.getState()),
    []
  );

  // Compute the final action based on execution state (shared by every step kind)
  const resolveFinalAction = useCallback(
    (action: string): string => {
      if (action === ACTION_TYPES.RUN && hasPendingPrompts()) {
        return isExecutionBusy(executionState)
          ? ACTION_TYPES.RUN_NEXT
          : ACTION_TYPES.RUN_BEFORE_CURRENT;
      }
      return action;
    },
    [hasPendingPrompts, executionState]
  );

  // Execute prompt (Run/Queue)
  const executePrompt = useCallback(
    (action: string) => {
      const finalAction = resolveFinalAction(action);

      // A linked step goes out as its own content plus the claim that it is
      // linked; the host keeps the link only if the preset still agrees.
      const linkedUpdate = linkedContentLocked ? linkedExecuteUpdate() : null;
      if (linkedUpdate) {
        lastSubmittedTextRef.current = linkedUpdate.text;
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          text: linkedUpdate.text,
          properties: linkedUpdate.properties,
          action: finalAction,
          promptName: promptName.trim(),
          ...editorStepPresetsPatchFields(),
        });
        clearEditorAfterDispatch();
        return;
      }

      if (isSubWorkflowMode) {
        const update = buildSubWorkflowUpdate();
        if (!update.text) return;

        lastSubmittedTextRef.current = update.text;
        const inlineCopy = getSubWorkflowNewStepInlineCopy(
          useEditorStore.getState()
        );
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          text: update.text,
          properties: update.properties,
          action: finalAction,
          promptName: promptName.trim(),
          ...(inlineCopy && { inlineCopy }),
          ...editorStepPresetsPatchFields(),
        });
        clearEditorAfterDispatch();
        return;
      }

      if (isScriptMode) {
        const command = scriptContent;
        if (!command) return;

        lastSubmittedTextRef.current = command;
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          text: command,
          properties: buildScriptUpdate().properties,
          action: finalAction,
          promptName: promptName.trim(),
          ...editorStepPresetsPatchFields(),
        });
        clearEditorAfterDispatch();
        return;
      }

      const text = promptText.trim();
      if (!text || !confirmAttachmentsReady(text)) return;

      const { properties: propertyValues } = getPropertyValues();

      // Save before clearing so we can restore on failure
      lastSubmittedTextRef.current = text;

      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.EXECUTE_PROMPT,
        text,
        properties: propertyValues,
        action: finalAction,
        promptName: promptName.trim(),
        ...editorStepPresetsPatchFields(),
      });

      clearEditorAfterDispatch(text);
    },
    [
      isScriptMode,
      isSubWorkflowMode,
      scriptContent,
      buildScriptUpdate,
      buildSubWorkflowUpdate,
      promptText,
      promptName,
      getPropertyValues,
      linkedContentLocked,
      resolveFinalAction,
      vscode,
    ]
  );

  const runInParallel = useCallback(() => {
    if (!runDispatchTargets.parallel.enabled) return;
    executePrompt(ACTION_TYPES.RUN_PARALLEL);
  }, [executePrompt, runDispatchTargets.parallel.enabled]);

  const sendSteerMessage = useCallback(
    (sessionId: string) => {
      const destination = runDispatchTargets.steer.find(
        (target) => target.sessionId === sessionId
      );
      if (!destination?.enabled || !activeWorkflowId) return;
      lastSubmittedTextRef.current = promptText.trim();
      sendEditorDraftAsSteer(activeWorkflowId, sessionId);
    },
    [activeWorkflowId, promptText, runDispatchTargets.steer]
  );

  // Steer destinations Alt+Enter can reach now. None inside an inline
  // workflow, whose footer has no Run menu: steering there would act on the
  // bound parent.
  const enabledSteerTargets = useMemo(
    () =>
      viewingInlineProjection
        ? []
        : runDispatchTargets.steer.filter(
            (target) => target.enabled && target.sessionId
          ),
    [runDispatchTargets.steer, viewingInlineProjection]
  );
  // Bumped to open the Run menu when Alt+Enter has several destinations.
  const [runMenuOpenRequest, setRunMenuOpenRequest] = useState(0);
  // Alt+Enter: steer the one live destination at once. With several, the
  // Run menu opens on its steer items rather than guessing which step.
  const handleEditorSteer = useCallback(() => {
    if (enabledSteerTargets.length === 1) {
      const [target] = enabledSteerTargets;
      if (target.sessionId) sendSteerMessage(target.sessionId);
      return;
    }
    if (enabledSteerTargets.length > 1) {
      setRunMenuOpenRequest((request) => request + 1);
    }
  }, [enabledSteerTargets, sendSteerMessage]);

  const runInNewWorkflow = useCallback(() => {
    const currentWorkflowId = useUiStore.getState().activeWorkflowId;
    const currentWorkflowName = workflowName || fileName || "current workflow";

    let text: string;
    let propertyValues: Record<string, unknown>;
    if (isSubWorkflowMode) {
      const update = buildSubWorkflowUpdate();
      text = update.text;
      if (!text) return;

      propertyValues = update.properties;
    } else if (isScriptMode) {
      text = scriptContent;
      if (!text) return;

      propertyValues = buildScriptUpdate().properties;
    } else {
      text = promptText.trim();
      if (!text || !confirmAttachmentsReady(text)) return;
      propertyValues = getPropertyValues().properties;
    }

    if (currentWorkflowId) {
      pendingNewWorkflowToastRef.current = {
        previousWorkflowId: currentWorkflowId,
        previousWorkflowName: currentWorkflowName,
        newWorkflowName: generateWorkflowNameFromPrompt(text, promptName),
      };
    }
    lastSubmittedTextRef.current = text;
    vscode.postMessage({
      type: MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW,
      text,
      properties: propertyValues,
      promptName: promptName.trim(),
    });
    clearEditorAfterDispatch(isPromptMode ? text : undefined);
  }, [
    buildScriptUpdate,
    buildSubWorkflowUpdate,
    fileName,
    getPropertyValues,
    isPromptMode,
    isScriptMode,
    isSubWorkflowMode,
    promptName,
    promptText,
    scriptContent,
    vscode,
    workflowName,
  ]);

  // Update existing prompt
  const handleUpdate = useCallback(() => {
    if (isBulkMode && multiSelection) {
      const keys = Object.keys(bulkPatch);
      if (keys.length === 0 || !canBulkUpdate) return;
      if (keys.length === 1 && keys[0] === PROMPT_PROPERTIES.COLOR) {
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_STEP_COLOR,
          indices: multiSelection.indices,
          color: bulkPatch.color ?? null,
        });
      } else {
        const propertyKeys = new Set(
          keys.filter((key) => key !== PROMPT_PROPERTIES.ENABLED) as Array<
            keyof PropertyValues
          >
        );
        const update = buildPropertyUpdateValues(bulkPatch, {
          includeNullsForDefaults: true,
          keys: propertyKeys,
          enabled: bulkPatch.enabled,
        });
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_STEPS,
          indices: multiSelection.indices,
          properties: update.properties,
          clearProperties: update.clearProperties,
          ...stepPresetsPatchFields([update.properties]),
        });
      }
      useEditorStore.getState().clearMultiSelection();
      return;
    }
    // A preset's step is written back to the preset, not to the queue.
    if (selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET) {
      savePresetEditorEdit();
      return;
    }
    // A linked step's preset content is read-only: only its display fields
    // are saved, and its own content goes back unchanged so the link holds.
    if (linkedContentLocked) {
      const { properties: displayValues, clearProperties: displayClears } =
        getPropertyValues(true);
      if (
        saveLinkedStepDisplay({
          name: promptName,
          properties: displayValues as Record<string, unknown>,
          clearProperties: displayClears,
        })
      ) {
        cancelEdit();
      }
      return;
    }
    const submitQueueUpdate = (
      submittedStep: WorkflowStep,
      fullMessage: Record<string, unknown>
    ) => {
      if (
        selectionTarget.kind === FINAL_STEP_PHASES.QUEUE &&
        isOnlyColorChange(originalPromptData, submittedStep)
      ) {
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_STEP_COLOR,
          indices: [selectionTarget.index],
          color: submittedStep.color ?? null,
        });
      } else {
        postWorkflowDefinitionMutation(vscode, fullMessage);
      }
    };

    // Script and sub-workflow steps carry their content under one step key:
    // a command, or a workflow path or inline definition. `text` is what the
    // message sends as its text.
    const nonPromptUpdate = isSubWorkflowMode
      ? (() => {
          const update = buildSubWorkflowUpdate();
          return {
            ...update,
            contentKey: PROMPT_PROPERTIES.WORKFLOW_REF,
            text: update.text,
            content: getSubWorkflowEditorWorkflow(useEditorStore.getState()),
            inlineCopy: getSubWorkflowInlineCopyChange(
              useEditorStore.getState()
            ),
          };
        })()
      : isScriptMode
        ? {
            contentKey:
              scriptUse !== undefined
                ? PROMPT_PROPERTIES.USE
                : PROMPT_PROPERTIES.SCRIPT,
            text: scriptContent,
            content: scriptContent,
            ...buildScriptUpdate(),
          }
        : null;

    if (nonPromptUpdate) {
      const {
        contentKey,
        text: content,
        properties: kindProperties,
        clearProperties,
      } = nonPromptUpdate;
      const inlineCopy =
        "inlineCopy" in nonPromptUpdate
          ? nonPromptUpdate.inlineCopy
          : undefined;
      if (!content) return;
      const stepContent =
        typeof nonPromptUpdate.content === "string"
          ? nonPromptUpdate.content.trim()
          : nonPromptUpdate.content;

      const named = promptName.trim() ? { name: promptName.trim() } : {};
      const submittedStep = {
        ...kindProperties,
        [contentKey]: stepContent,
        ...named,
      } as WorkflowStep;

      if (selectionTarget.kind === FINAL_STEP_PHASES.QUEUE) {
        submitQueueUpdate(submittedStep, {
          type: MESSAGE_TYPES.UPDATE_PROMPT,
          index: selectionTarget.index,
          text: content,
          properties: kindProperties,
          clearProperties,
          promptName: promptName.trim(),
          ...(isPromptCompleted && { rewindCompletedStep: true }),
          ...(inlineCopy && { inlineCopy }),
          ...stepPresetsPatchFields([submittedStep]),
        });
      } else if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
          finalStep: {
            ...kindProperties,
            [contentKey]: stepContent,
            ...named,
            ...(!stepEnabled && { enabled: false }),
          },
          clearProperties,
          ...(inlineCopy && { inlineCopy }),
          ...stepPresetsPatchFields([submittedStep]),
        });
      } else {
        return;
      }
      cancelEdit();
      return;
    }

    const text = promptText.trim();
    if (!text || !confirmAttachmentsReady(text)) return;

    const { properties: propertyValues, clearProperties } =
      getPropertyValues(true);

    if (selectionTarget.kind === FINAL_STEP_PHASES.QUEUE) {
      submitQueueUpdate(
        {
          prompt: text,
          ...(promptName.trim() ? { name: promptName.trim() } : {}),
          ...propertyValues,
        } as WorkflowStep,
        {
          type: MESSAGE_TYPES.UPDATE_PROMPT,
          index: selectionTarget.index,
          text,
          properties: propertyValues,
          clearProperties,
          promptName: promptName.trim(),
          ...(isPromptCompleted && { rewindCompletedStep: true }),
          ...editorStepPresetsPatchFields(),
        }
      );
    } else if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
        finalStep: {
          ...propertyValues,
          ...(promptName.trim() ? { name: promptName.trim() } : {}),
          prompt: text,
        },
        clearProperties: includeEmptyPromptNameClear(
          clearProperties,
          promptName
        ),
        ...editorStepPresetsPatchFields(),
      });
    } else {
      return;
    }

    // Return to new prompt mode
    cancelEdit();
  }, [
    isBulkMode,
    linkedContentLocked,
    multiSelection,
    bulkPatch,
    canBulkUpdate,
    isScriptMode,
    isSubWorkflowMode,
    buildSubWorkflowUpdate,
    buildScriptUpdate,
    scriptContent,
    scriptUse,
    stepEnabled,
    selectionTarget,
    promptText,
    getPropertyValues,
    vscode,
    cancelEdit,
    promptName,
    isPromptCompleted,
    originalPromptData,
  ]);

  const handleCancel = useCallback(() => {
    if (isBulkMode) {
      useEditorStore.getState().clearMultiSelection();
      return;
    }
    cancelEdit();
  }, [cancelEdit, isBulkMode]);

  // Keyboard shortcut handlers for CodeMirror — mirror the footer button disabled states
  const handleEditorRun = useCallback(() => {
    // The host refuses Run in an inline projection, where the footer hides it.
    if (
      !isEditMode &&
      !isExternallyManaged &&
      !isInlineProjection &&
      runBlockedReason === undefined &&
      promptText.trim().length > 0
    ) {
      executePrompt(ACTION_TYPES.RUN);
    }
  }, [
    isEditMode,
    isExternallyManaged,
    isInlineProjection,
    runBlockedReason,
    promptText,
    executePrompt,
  ]);

  const handleEditorQueue = useCallback(() => {
    if (!isEditMode && !isExternallyManaged && promptText.trim().length > 0) {
      executePrompt(ACTION_TYPES.QUEUE);
    }
  }, [isEditMode, isExternallyManaged, promptText, executePrompt]);

  // The Run menu's own shortcuts work only where the footer shows that menu:
  // both destinations act on the bound parent, never on an inline projection.
  const hasRunMenu = !isEditMode && !viewingInlineProjection;

  const handleEditorRunInParallel = useCallback(() => {
    // runInParallel itself checks that the destination is enabled.
    if (hasRunMenu) runInParallel();
  }, [hasRunMenu, runInParallel]);

  const handleEditorRunInNewWorkflow = useCallback(() => {
    if (hasRunMenu && runDispatchTargets.newWorkflow.enabled) {
      runInNewWorkflow();
    }
  }, [hasRunMenu, runDispatchTargets.newWorkflow.enabled, runInNewWorkflow]);

  // Handle editor text change
  const handleTextChange = useCallback(
    (text: string) => {
      setPromptText(text);
    },
    [setPromptText]
  );

  const convertShellEscapeToScript = useCallback(
    (command: string) => {
      setStepType(STEP_TYPES.SCRIPT);
      setScriptCommand(command);
    },
    [setScriptCommand, setStepType]
  );

  // Sync ScriptConditionEditor value to individual script store fields
  const handleScriptChange = useCallback(
    (updated: ScriptConditionValue) => {
      setScriptCommand(updated.script ?? "");
      setScriptTimeoutSec(updated.timeoutSec);
      setScriptOnPass(updated.onPass ?? CONDITION_ACTIONS.CONTINUE);
      setScriptOnFail(updated.onFail ?? CONDITION_ACTIONS.STOP_WORKFLOW);
      setScriptCompareSource(updated.compareSource ?? DEFAULT_COMPARE_SOURCE);
      setScriptOperator(updated.operator ?? DEFAULT_SCRIPT_OPERATOR);
      setScriptExpected(String(updated.expected ?? ""));
      setScriptIgnoreCase(updated.ignoreCase ?? false);
      setScriptEnv(updated.env);
      setScriptExecutionMode(updated.executionMode);
      setScriptShell(updated.shell);
    },
    [
      setScriptCommand,
      setScriptTimeoutSec,
      setScriptOnPass,
      setScriptOnFail,
      setScriptCompareSource,
      setScriptOperator,
      setScriptExpected,
      setScriptIgnoreCase,
      setScriptEnv,
      setScriptExecutionMode,
      setScriptShell,
    ]
  );

  // "Run Next" whenever the step will not start at once: it waits for the
  // running step, or goes ahead of pending ones.
  const getRunButtonText = () => {
    return hasPendingPrompts() || isExecutionBusy(executionState)
      ? "Run Next"
      : "Run";
  };

  // Get button tooltip based on workflow state. The queue is where a step
  // goes; "append" is the action, matching the header's Append menu items.
  // "Ctrl+Enter"/"Ctrl+Shift+Enter" stay literal on every OS, including macOS
  // — a deliberate branding choice (see dev/reference/KEYBOARD_SHORTCUTS.md).
  // Do not run these through @utils/platform's formatShortcut.
  const getRunButtonTooltip = () => {
    const action = (() => {
      if (!hasActiveQueue) return "Append step to a new workflow and start it";
      const busy = isExecutionBusy(executionState);
      if (hasPendingPrompts()) {
        return busy
          ? "Append step to the front of the queue, to run when the current step finishes"
          : "Append step to the front of the queue and start the workflow";
      }
      if (busy) {
        return "Append step to the end of the queue, to run when the current step finishes";
      }
      switch (executionState) {
        case EXECUTION_STATES.IDLE:
          return "Append step to the end of the queue and start the workflow";
        case EXECUTION_STATES.COMPLETED:
          return "Append step to the end of the queue and resume the workflow";
        default:
          return "Append step to the end of the queue and run it";
      }
    })();
    const shortcut = `${action} (Ctrl+Enter)`;
    // Point anyone expecting "send now" at the steer that does that.
    if (enabledSteerTargets.length === 0) return shortcut;
    const destination =
      enabledSteerTargets.length === 1 ? "the running step" : "a running step";
    return `${shortcut}\n\nTo send it to ${destination} now instead, press ${formatSteerShortcut()} to steer.`;
  };

  const getQueueButtonTooltip = () => {
    if (!hasActiveQueue) {
      return "Append step to a new workflow without starting it (Ctrl+Shift+Enter)";
    }
    return "Append step to the end of the queue without starting the workflow (Ctrl+Shift+Enter)";
  };

  return (
    <div
      ref={editorContainerRef}
      className="prompt-editor flex flex-col flex-1 min-h-0 overflow-hidden"
    >
      <FieldDiagnostic
        id="workflow-schema-warnings"
        diagnostics={schemaWarnings.map((warning) => ({
          id: warning.propertyPointer,
          severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
          message: warning.message,
        }))}
        className="border-b border-(--vscode-widget-border,var(--vscode-panel-border)) px-2 py-1"
      />
      {/* Workflow mode's File / Inline switch, above the wrapped step's editor */}
      {isSubWorkflowMode && !isBulkMode && (
        <SubWorkflowFormBar
          disabled={isExternallyManaged || linkedContentLocked}
        />
      )}

      {/* CodeMirror Editor + Properties Drawer container (prompt mode only) */}
      {isPromptMode && (
        // overflow-clip (not overflow-hidden): PromptPropertiesDrawer's closed-state
        // `translateY` pushes its transformed box below this wrapper's own
        // bounds, which — per the CSS scrollable-overflow spec — still counts
        // toward this element's scrollable overflow even though it's clipped
        // from view. `overflow: hidden` clips the paint but still permits a
        // program/browser to set `scrollTop` into that hidden region (exactly
        // like the iOS `overflow: hidden` scrollTop quirk handled in App.tsx);
        // dragging a text selection near/past the bottom edge triggers
        // Chromium's native "auto-scroll the nearest scrollable ancestor to
        // reveal the selection focus" behavior, which scrolls this wrapper
        // into that hidden region and un-clips the drawer mid-drag. `clip`
        // disables scrolling (including programmatic) entirely, so there is no
        // scroll position left for that behavior to move into.
        <div className="prompt-editor-wrapper flex flex-col flex-1 min-h-0 overflow-clip relative isolate">
          <CodeMirrorEditor
            value={isBulkMode ? "" : promptText}
            onChange={isBulkMode ? ignoreBulkEditorChange : handleTextChange}
            placeholder={
              bulkPlaceholder ??
              (isFinalStep
                ? EDITOR_PLACEHOLDER_TEXT.FINAL_PROMPT(isStandalone)
                : isEditMode
                  ? EDITOR_PLACEHOLDER_TEXT.WITH_DROP_FILES_HINT(
                      EDITOR_PLACEHOLDER_TEXT.EMPTY_PROMPT,
                      isStandalone
                    )
                  : EDITOR_PLACEHOLDER_TEXT.DEFAULT(isStandalone))
            }
            affUri={affUri}
            dicUri={dicUri}
            readOnly={isExternallyManaged || isBulkMode || linkedContentLocked}
            onRun={handleEditorRun}
            onQueue={handleEditorQueue}
            onSteer={handleEditorSteer}
            onRunInParallel={handleEditorRunInParallel}
            onRunInNewWorkflow={handleEditorRunInNewWorkflow}
            stepCount={stepCount}
            hasFinalStep={hasFinalStep}
            hasPreCondition={hasPreCondition}
            workflowCompletionContext={workflowCompletionContext}
            onRevealVariable={revealWorkflowVariable}
            onDefineVariable={
              isExternallyManaged ? undefined : defineAndRevealWorkflowVariable
            }
            onConvertShellEscapeToScript={
              isExternallyManaged ? undefined : convertShellEscapeToScript
            }
            pendingInsertRequest={pendingPromptEditorInsert}
            onInsertApplied={consumePromptEditorInsert}
            pendingFocusRequest={pendingPromptEditorFocus}
            onFocusApplied={consumePromptEditorFocus}
            recentPrompts={RECENT_PROMPTS_MENU}
          />

          {/* Properties Drawer (slides up from bottom, overlays only editor) */}
          <PromptPropertiesDrawer
            isOpen={promptPropertiesDrawerOpen}
            onClose={closePromptPropertiesDrawer}
            activePage={drawerActivePage}
            onRequestPage={handleCompatibilityReview}
            hasPreCondition={hasPreCondition}
          />
        </div>
      )}

      {/* Script step fields (script mode only) */}
      {isScriptMode && (
        <div className="flex flex-col flex-1 min-h-0 overflow-auto px-3 py-3 bg-editor-bg">
          {!isBulkMode && (
            <div className="mb-4 space-y-2">
              <label
                htmlFor="script-step-source"
                className="text-xs font-semibold uppercase text-description-fg"
              >
                Source
              </label>
              <ConditionSourceSelect
                id="script-step-source"
                schemaPath="steps[]"
                triggerAriaLabel="Script source"
                site={CONDITION_USE_SITES.SCRIPT_STEP}
                conditions={conditionCatalog}
                {...conditionPicker}
                libraryResolves
                value={
                  scriptUse === undefined
                    ? { kind: CONDITION_SOURCE_KINDS.CUSTOM }
                    : { kind: CONDITION_SOURCE_KINDS.PRESET, name: scriptUse }
                }
                allowNone={false}
                customLabel="Custom script"
                disabled={isExternallyManaged || linkedContentLocked}
                onChange={(source) => {
                  if (source.kind === CONDITION_SOURCE_KINDS.PRESET) {
                    handleScriptChange({
                      script: "",
                      executionMode: scriptExecutionMode,
                    });
                    useEditorStore.setState({
                      scriptUse: source.name,
                      scriptParams: undefined,
                      scriptMcpLiteralEnvKeys: undefined,
                    });
                  } else if (source.kind === CONDITION_SOURCE_KINDS.CUSTOM) {
                    useEditorStore.setState({
                      scriptUse: undefined,
                      scriptParams: undefined,
                      scriptMcpLiteralEnvKeys: undefined,
                      isDirty: true,
                    });
                  }
                }}
              />
              {scriptUse !== undefined && (
                <PresetReferenceSummary
                  reference={{ use: scriptUse, params: scriptParams }}
                  conditions={resolvableConditions}
                  site={CONDITION_USE_SITES.SCRIPT_STEP}
                  idPrefix="script-step"
                  disabled={isExternallyManaged || linkedContentLocked}
                  onChange={(reference) =>
                    useEditorStore.setState({
                      scriptParams: reference.params,
                      isDirty: true,
                    })
                  }
                  onCustomize={(condition) => {
                    handleScriptChange({
                      ...condition,
                      executionMode: scriptExecutionMode,
                    });
                    useEditorStore.setState({
                      scriptUse: undefined,
                      scriptParams: undefined,
                      scriptMcpLiteralEnvKeys: useEditorStore
                        .getState()
                        .scriptMcpLiteralEnvKeys?.filter((key) =>
                          Object.prototype.hasOwnProperty.call(
                            scriptParams ?? {},
                            key
                          )
                        ),
                      isDirty: true,
                    });
                  }}
                />
              )}
            </div>
          )}
          {!isBulkMode && scriptUse === undefined && (
            <ScriptConditionEditor
              variant="scriptStep"
              schemaPath="steps[]"
              value={{
                script: scriptCommand,
                timeoutSec: scriptTimeoutSec,
                onPass: scriptOnPass,
                onFail: scriptOnFail,
                compareSource: scriptCompareSource,
                operator: scriptOperator,
                expected: scriptExpected,
                ignoreCase: scriptIgnoreCase,
                env: scriptEnv,
                executionMode: scriptExecutionMode,
                shell: scriptShell,
              }}
              onChange={handleScriptChange}
              scriptLabel="Script command"
              disabled={isExternallyManaged || linkedContentLocked}
              idPrefix="script-step"
            />
          )}
          <div className="mt-4 space-y-4 rounded-sm border border-panel-border p-3">
            {/* An inline step's colour is the workflow step's, set below. */}
            {globalSettings.stepColorMode !== STEP_COLOR_MODES.NONE &&
              !isSubWorkflowMode && <StepColorField idPrefix="script-step" />}
            <SecretGrantsEditor
              value={properties.secrets}
              inheritedValue={inheritedScriptSecrets}
              onChange={(secrets) => setProperty("secrets", secrets)}
              idPrefix="script-step-secrets"
              title="Grant named credentials to this script step. Script steps have no inline !NAME references."
            />
            <div className="space-y-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="script-step-error-behavior-mode"
                  className="text-xs font-semibold uppercase text-description-fg"
                  title="Controls what happens when this script step encounters an internal error."
                >
                  Error Behavior
                </label>
                <CustomSelect
                  id="script-step-error-behavior-mode"
                  value={scriptErrorBehaviorMode}
                  onChange={(value) => {
                    if (value === PROPERTY_EDITOR_MODES.INHERIT) {
                      setProperty("errorBehavior", undefined);
                    } else {
                      setProperty("errorBehavior", {
                        onError: CONDITION_ACTIONS.STOP_WORKFLOW,
                      } as ErrorBehavior);
                    }
                  }}
                  schemaPath="errorBehavior"
                  options={scriptErrorBehaviorOptions}
                />
              </div>
              {scriptErrorBehaviorMode === PROPERTY_EDITOR_MODES.CUSTOM && (
                <ErrorBehaviorEditor
                  value={properties.errorBehavior}
                  onChange={(updated) => setProperty("errorBehavior", updated)}
                  idPrefix="script-step-error"
                  schemaPath="errorBehavior"
                  onClearVariable={() =>
                    setProperty("errorBehavior", undefined)
                  }
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sub-workflow step fields (Workflow mode only) */}
      {isSubWorkflowMode && (
        <div className="flex flex-col flex-1 min-h-0 overflow-auto px-3 py-3 bg-editor-bg">
          {!isBulkMode && (
            <SubWorkflowStepFields
              disabled={isExternallyManaged || linkedContentLocked}
            />
          )}
        </div>
      )}

      {/* File-reference badge — shown when editor contains only a file path (prompt mode only) */}
      {isPromptMode && isFileRef && (
        <div
          className="flex items-center gap-1 px-2 py-1 text-xs"
          style={{
            color:
              fileRefValidation?.exists && fileRefValidation.isEmpty
                ? "var(--vscode-editorWarning-foreground)"
                : fileRefValidation?.exists === false
                  ? "var(--vscode-editorWarning-foreground)"
                  : "var(--vscode-textLink-foreground)",
            backgroundColor: "var(--vscode-editor-background)",
            borderTop:
              "1px solid var(--vscode-widget-border, var(--vscode-panel-border))",
          }}
        >
          {fileRefValidation?.exists === false ? (
            <>
              <Icon name="warning" style={{ fontSize: "11px" }} />
              <span>
                File not found — will be sent as literal text at execution
              </span>
            </>
          ) : fileRefValidation?.isEmpty ? (
            <>
              <Icon name="warning" style={{ fontSize: "11px" }} />
              <span>Prompt file is empty</span>
            </>
          ) : (
            <>
              <Icon name="file" style={{ fontSize: "11px" }} />
              <span>
                File reference — prompt will be read from this path at execution
              </span>
            </>
          )}
        </div>
      )}

      {isPromptMode && (
        <FieldDiagnostic
          id="prompt-image-compatibility"
          diagnostics={imageCompatibilityDiagnostics}
          className="border-t border-(--vscode-widget-border,var(--vscode-panel-border)) px-2 py-1"
        />
      )}

      {/* Editor Footer with actions (outside wrapper, not covered by drawer) */}
      <EditorFooter
        isEditMode={isEditMode || isBulkMode}
        isBulkMode={isBulkMode}
        canBulkUpdate={canBulkUpdate && Object.keys(bulkPatch).length > 0}
        bulkUpdateDisabledReason={bulkUpdateDisabledReason}
        canBulkEditPromptProperties={canBulkEditPromptProperties}
        bulkPropertyDisabledReason={bulkPropertyDisabledReason}
        bulkHarnessOptionsDisabled={bulkHarnessOptionsDisabled}
        isPresetMode={isPresetTarget}
        presetSaveBlockedReason={presetSaveBlockedReason}
        isPromptCompleted={isPromptCompleted}
        isPromptBeingSent={isPromptBeingSent}
        hasContent={
          getStepDraftContent({
            stepType,
            promptText,
            scriptCommand,
            scriptUse,
            subWorkflowPath,
            subWorkflowInline,
          }).trim().length > 0
        }
        hasPendingPrompts={hasPendingPrompts()}
        runButtonText={getRunButtonText()}
        runButtonTooltip={getRunButtonTooltip()}
        queueButtonTooltip={getQueueButtonTooltip()}
        runBlockedReason={runBlockedReason}
        isRunModeFrame={isEditableRunModeFrame}
        onRun={() => executePrompt(ACTION_TYPES.RUN)}
        onRunInParallel={runInParallel}
        onRunInNewWorkflow={runInNewWorkflow}
        onSendSteerMessage={sendSteerMessage}
        runMenuOpenRequest={runMenuOpenRequest}
        runInParallelTarget={runDispatchTargets.parallel}
        newWorkflowTarget={runDispatchTargets.newWorkflow}
        steerTargets={runDispatchTargets.steer}
        onQueue={() => executePrompt(ACTION_TYPES.QUEUE)}
        onUpdate={handleUpdate}
        onCancel={handleCancel}
        onToggleProperties={togglePromptPropertiesDrawer}
        propertiesOpen={promptPropertiesDrawerOpen}
        isExternallyManaged={isExternallyManaged}
        externalReadOnlyLabel={externalReadOnlyLabel}
        drawerActivePage={drawerActivePage}
        onDrawerTabChange={setDrawerActivePage}
        drawerHarnessId={drawerCurrentHarness}
        drawerTabOverrides={drawerTabOverrides}
      />
    </div>
  );
};
