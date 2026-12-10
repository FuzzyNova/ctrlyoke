import React, { useState, useRef, useEffect, useCallback } from "react";
import { useEditorStore } from "../../store/editorStore";
import { useUiStore } from "../../store/uiStore";
import { useWorkflowStore } from "../../store/workflowStore";
import { useBulkSelectionGates } from "../../hooks/useBulkSelectionGates";
import { getBulkDisplayValue, MIXED_VALUE } from "../../store/editorStore";
import {
  selectSettingWriteScope,
  useSettingsStore,
} from "../../store/settingsStore";
import { useElementTier } from "../../hooks/useElementNarrow";
import { useAttachmentTokenCount } from "../../hooks/useAttachmentTokenCount";
import { useVsCodeApi } from "../../hooks/useVsCodeApi";
import { StepEditor, type PromptFileAction } from "../editor/StepEditor";
import {
  buildExecutionModeSubmenu,
  ExecutionModeQuickPicker,
  useExecutionModeChoice,
} from "../editor/ExecutionModeQuickPicker";
import type { ContextMenuEntry } from "../shared/ContextMenu";
import { StepTypePicker } from "../editor/StepTypePicker";
import { StepColorSwatch } from "./StepColorSwatch";
import { PanelBar, IconToggleButton } from "../shared";
import { HARNESS_DISPLAY_NAMES } from "../shared/HarnessDropdown";
import { StatusBanner, STATUS_BANNER_TONES } from "../shared/StatusBanner";
import { PromptTokenCount } from "../shared/PromptTokenCount";
import {
  FINAL_STEP_PHASES,
  EDITOR_TARGET_KINDS,
  MESSAGE_TYPES,
} from "../../types/messages";
import {
  KEYBOARD_KEYS,
  STEP_COLOR_MODES,
  EDITOR_PLACEHOLDER_TEXT,
  PROMPT_PROPERTIES,
  BULK_EDIT_DISABLED_REASONS,
  SUB_WORKFLOW_EDITOR_LABELS,
  INLINE_PROJECTION_UI_TEXT,
  PANEL_SHORTCUT_TARGETS,
  STEP_PRESET_SAVE_TARGETS,
} from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { useIsReadOnlyRunModeFrame } from "@hooks/useIsViewingInlineProjection";
import { useRunModeSelectionLock } from "@hooks/useRunModeSelectionLock";
import { useTouchTap } from "@hooks/useTouchTap";
import { triggerPanelAnimation } from "@utils/panelAnimation";
import { EDITOR_SECTION_ID } from "@utils/focusMode";
import { getExternalReadOnlyLabel } from "@utils/externalRunner";
import { formatSessionIdPreview } from "@utils/stepOverrideChips";
import { useActiveWorkflowExternalOwner } from "@hooks/useActiveWorkflowExternalOwner";
import { Icon } from "../shared/Icon";
import { EditorStepActions } from "../editor/EditorStepActions";
import { presetEditorBanner } from "@utils/presetEditor";
import { useEditedLinkedStep } from "@hooks/useEditedLinkedStep";
import { LinkedStepBanner } from "../editor/LinkedStepBanner";
import { WorkflowVariableValue } from "../shared/WorkflowVariableValue";
import { isPromptStep } from "@root/types/CtrlYokeTypes";
import {
  isPromptEditorStepType,
  isScriptEditorStepType,
  isSubWorkflowEditorStepType,
} from "@utils/stepDraftContent";

/** Width tiers for the editor header row, from the section's own content width. */
const EDITOR_HEADER_TIERS = {
  WIDE: "wide",
  NARROW: "narrow",
  COMPACT: "compact",
  MINIMAL: "minimal",
} as const;
type EditorHeaderTier =
  (typeof EDITOR_HEADER_TIERS)[keyof typeof EDITOR_HEADER_TIERS];

const EDITOR_HEADER_NARROW_THRESHOLD = 600;
// Below this, the name + token count no longer fit on one line without the
// token count truncating away — stack them into two lines instead.
const EDITOR_HEADER_COMPACT_THRESHOLD = 460;
// Below this, the execution mode picker and the .gitignore toggle fold into
// the step actions' … menu too, leaving room for the step label.
const EDITOR_HEADER_MINIMAL_THRESHOLD = 280;

/** The .gitignore toggle's name and icons, as a button or a menu row. */
const GITIGNORE_TOGGLE = {
  label: "Respect .gitignore for completions",
  activeIcon: "repo-selected",
  inactiveIcon: "repo",
} as const;

function resolveEditorHeaderTier(width: number): EditorHeaderTier {
  if (width < EDITOR_HEADER_MINIMAL_THRESHOLD)
    return EDITOR_HEADER_TIERS.MINIMAL;
  if (width < EDITOR_HEADER_COMPACT_THRESHOLD)
    return EDITOR_HEADER_TIERS.COMPACT;
  if (width < EDITOR_HEADER_NARROW_THRESHOLD) return EDITOR_HEADER_TIERS.NARROW;
  return EDITOR_HEADER_TIERS.WIDE;
}

/**
 * EditorSection - Collapsible section containing the prompt editor
 *
 * Features:
 * - Collapsible header with title and collapse button
 * - Mode indicator showing "New Prompt" or "Editing: Prompt N of M"
 * - Optional prompt name input in new prompt mode
 * - Contains StepEditor component
 * - Handles section collapse state persistence
 */
const EditorSectionInner: React.FC = () => {
  const {
    selectionTarget,
    promptName,
    setPromptName,
    promptText,
    replyContext,
    cancelReplyToStep,
    stepType,
    stepEnabled,
    setStepType,
    setStepEnabled,
    multiSelection,
    bulkPatch,
  } = useEditorStore();
  const { editorCollapsed, toggleEditorCollapse } = useUiStore();
  const steps = useWorkflowStore((s) => s.steps);
  const { globalSettings } = useSettingsStore();
  const vscode = useVsCodeApi();

  // Derive whether the active workflow is CLI-managed (read-only watch mode)
  const activeExternalOwner = useActiveWorkflowExternalOwner();
  // A run-mode frame the host keeps read-only (a file child) shows a child run
  // the composer cannot append to, and the step editor opens read-only — the
  // same lock an externally managed run gets. A joined child's frame is
  // editable (design §8.3): the composer works, and only an executed step's
  // editor locks, with the reason as its tooltip.
  const isReadOnlyRunModeFrame = useIsReadOnlyRunModeFrame();
  const executedStepLock = useRunModeSelectionLock();
  // A library preset belongs to settings, not to the displayed workflow, so
  // a read-only workflow does not lock its editor (a workflow's own preset
  // is written to that workflow and stays locked with it).
  const presetTarget =
    selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET
      ? selectionTarget
      : null;
  const isLibraryPreset =
    presetTarget !== null &&
    presetTarget.source !== STEP_PRESET_SAVE_TARGETS.WORKFLOW;
  const editedLinkedStep = useEditedLinkedStep();
  const isExternallyManaged =
    !isLibraryPreset &&
    (activeExternalOwner != null ||
      isReadOnlyRunModeFrame ||
      executedStepLock !== null);
  const externalReadOnlyLabel = isReadOnlyRunModeFrame
    ? INLINE_PROJECTION_UI_TEXT.RUN_MODE_READ_ONLY_LABEL
    : (executedStepLock ?? getExternalReadOnlyLabel(activeExternalOwner));

  const isEditMode = selectionTarget.kind !== EDITOR_TARGET_KINDS.NEW_PROMPT;
  const bulkGates = useBulkSelectionGates();
  const isBulkMode = multiSelection !== null;
  const selectedIndices = bulkGates.indices;
  const bulkCapabilities = bulkGates.capabilities;
  const bulkHasLocked = bulkGates.hasLockedStep;
  const bulkEnabled = isBulkMode
    ? getBulkDisplayValue(
        { multiSelection, bulkPatch },
        steps,
        PROMPT_PROPERTIES.ENABLED
      )
    : stepEnabled;
  const bulkUpdateAllowed =
    isBulkMode &&
    Object.keys(bulkPatch).length > 0 &&
    Object.keys(bulkPatch).every((key) =>
      key === PROMPT_PROPERTIES.COLOR
        ? Boolean(bulkCapabilities?.canEditColor)
        : key === PROMPT_PROPERTIES.ENABLED
          ? Boolean(bulkCapabilities?.canToggleEnabled)
          : Boolean(bulkCapabilities?.canEditPromptProperties)
    );
  const bulkUpdateDisabledReason = bulkHasLocked
    ? BULK_EDIT_DISABLED_REASONS.LOCKED_STEPS
    : BULK_EDIT_DISABLED_REASONS.NO_EDITABLE_CHANGE;
  const bulkPromptPropertyDisabledReason =
    bulkGates.promptPropertyDisabledReason;
  const bulkHarnessOptionsDisabled =
    bulkGates.harnessScopedDisabledReason !== undefined;
  const promptsSelected =
    isBulkMode &&
    selectedIndices.every((index) => {
      const step = steps[index];
      return step === undefined || isPromptStep(step);
    });
  const bulkPlaceholder = !isBulkMode
    ? undefined
    : bulkHasLocked
      ? EDITOR_PLACEHOLDER_TEXT.BULK_LOCKED(selectedIndices.length)
      : promptsSelected
        ? EDITOR_PLACEHOLDER_TEXT.BULK_PROMPTS(selectedIndices.length)
        : EDITOR_PLACEHOLDER_TEXT.BULK_STEPS(selectedIndices.length);
  const enabledMixed = bulkEnabled === MIXED_VALUE;
  const bulkToggleDisabledReason = bulkGates.toggleDisabledReason;
  const totalPrompts = steps.length;
  const [promptFileAction, setPromptFileAction] =
    useState<PromptFileAction | null>(null);
  // A file-reference prompt sends the file's text, so count that (with its
  // own references expanded) instead of the path once the file resolves.
  const [promptFileContent, setPromptFileContent] = useState<string | null>(
    null
  );

  // Steps preceding this prompt — folds into prior-context ($previous, $step:N)
  // token estimates. Editing queue step i: steps 0..i-1 precede it. New prompt
  // or final step: every queue step precedes it. Mirrors StepEditor.
  const stepCount =
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? selectionTarget.index
      : steps.length;
  const tokenCount = useAttachmentTokenCount(
    promptFileContent ?? promptText,
    stepCount
  );

  const [sectionRef, headerTier] = useElementTier<
    EditorHeaderTier,
    HTMLElement
  >(resolveEditorHeaderTier, EDITOR_HEADER_TIERS.WIDE);
  const isNarrow = headerTier !== EDITOR_HEADER_TIERS.WIDE;
  const isMinimal = headerTier === EDITOR_HEADER_TIERS.MINIMAL;
  const isCompact = isMinimal || headerTier === EDITOR_HEADER_TIERS.COMPACT;

  // Inline name editing state
  const [isEditingName, setIsEditingName] = useState(false);
  const [nameEditValue, setNameEditValue] = useState("");
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Focus input when editing starts
  useEffect(() => {
    if (isEditingName && nameInputRef.current) {
      nameInputRef.current.focus();
      nameInputRef.current.select();
    }
  }, [isEditingName]);

  const startNameEditing = useCallback(() => {
    if (isExternallyManaged) return;
    setNameEditValue(promptName);
    setIsEditingName(true);
  }, [isExternallyManaged, promptName]);

  const saveNameEdit = useCallback(() => {
    setPromptName(nameEditValue.trim());
    setIsEditingName(false);
  }, [nameEditValue, setPromptName]);

  const cancelNameEdit = useCallback(() => {
    setIsEditingName(false);
  }, []);

  const handleRespectGitignoreChange = useCallback(
    (checked: boolean) => {
      vscode.postMessage({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: "ui.respectGitignoreForCompletions",
        value: checked,
        scope: selectSettingWriteScope(
          useSettingsStore.getState(),
          "ui.respectGitignoreForCompletions"
        ),
      });
    },
    [vscode]
  );

  const handleNameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === KEYBOARD_KEYS.ENTER) saveNameEdit();
    else if (e.key === KEYBOARD_KEYS.ESCAPE) cancelNameEdit();
  };

  const isScriptMode = isScriptEditorStepType(stepType);
  const isSubWorkflowMode = isSubWorkflowEditorStepType(stepType);
  const isPromptMode = isPromptEditorStepType(stepType);
  const isPromptContent = isPromptEditorStepType(stepType);
  const showExecutionMode =
    !isExternallyManaged && (!isSubWorkflowMode || isPromptContent);

  // At the minimal tier the execution mode (as a submenu, like the Add step
  // menu's preset submenus) and the .gitignore toggle join the … menu.
  const executionModeChoice = useExecutionModeChoice();
  const minimalMenuEntries: ContextMenuEntry[] = [];
  if (isMinimal) {
    if (showExecutionMode) {
      minimalMenuEntries.push(buildExecutionModeSubmenu(executionModeChoice));
    }
    if (!isExternallyManaged) {
      const respectGitignore = globalSettings.respectGitignore;
      minimalMenuEntries.push({
        label: GITIGNORE_TOGGLE.label,
        icon: respectGitignore
          ? GITIGNORE_TOGGLE.activeIcon
          : GITIGNORE_TOGGLE.inactiveIcon,
        disabled: false,
        checked: respectGitignore,
        onClick: () => handleRespectGitignoreChange(!respectGitignore),
      });
    }
  }

  // Below EDITOR_HEADER_COMPACT_THRESHOLD the name + token count no longer
  // fit on one line without the token count truncating away, so stack them.
  const showStackedTokens =
    isCompact &&
    !isExternallyManaged &&
    !isEditingName &&
    !isBulkMode &&
    stepEnabled &&
    isPromptContent;

  // Generate mode indicator text (includes name when set)
  const getModeText = () => {
    if (isBulkMode)
      return `${selectedIndices.length} ${promptsSelected ? "prompts" : "steps"} selected`;
    if (selectionTarget.kind === EDITOR_TARGET_KINDS.PRESET) {
      return `Editing preset: ${selectionTarget.name}`;
    }
    if (isEditMode) {
      if (promptName) return `Editing: ${promptName}`;
      if (selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP) {
        if (isSubWorkflowMode) return SUB_WORKFLOW_EDITOR_LABELS.editingFinal;
        return isScriptMode ? "Editing: Final Script" : "Editing: Final Step";
      }
      if (isScriptMode) return "Editing: Script";
      if (isSubWorkflowMode) return SUB_WORKFLOW_EDITOR_LABELS.editing;
      return `Editing: Prompt ${selectionTarget.index + 1} of ${totalPrompts}`;
    }
    if (promptName) return `New: ${promptName}`;
    if (isSubWorkflowMode) return SUB_WORKFLOW_EDITOR_LABELS.newStep;
    return isScriptMode ? "New Script" : "New Prompt";
  };

  function handleToggle() {
    triggerPanelAnimation();
    toggleEditorCollapse();
  }
  const collapseTap = useTouchTap(handleToggle);

  const replySessionId = replyContext && (
    <span title={replyContext.sessionId}>
      {formatSessionIdPreview(replyContext.sessionId)}
    </span>
  );

  if (editorCollapsed) {
    return (
      <PanelBar
        orientation="horizontal"
        icon="edit"
        title="Editor"
        onClick={handleToggle}
        shortcutTarget={PANEL_SHORTCUT_TARGETS.STEP_EDITOR}
      />
    );
  }

  return (
    <section
      ref={sectionRef}
      id={EDITOR_SECTION_ID}
      className="editor-section flex flex-col h-full min-h-0 bg-editor-bg"
    >
      {/* Section Header. cy-no-select: all controls, same as the other
          headers — on iOS a stray selection here can swallow the collapse
          tap. The name input stays selectable (see .cy-no-select in
          globals.css). */}
      <div className="cy-section-header cy-no-select">
        {/* Left: Collapse trigger (chevron + icon + label) */}
        <button
          type="button"
          className="icon-btn cy-section-header-btn appearance-none"
          {...collapseTap}
          aria-label="Collapse editor"
          title={withPanelShortcutHint(
            "Collapse editor",
            PANEL_SHORTCUT_TARGETS.STEP_EDITOR
          )}
        >
          <Icon
            name="chevron-right"
            className="text-xs rotate-90 transition-transform duration-150"
          />
          <Icon name="edit" className="text-sm" />
          {!isNarrow && (
            <span className="text-xs font-semibold uppercase tracking-wide">
              Editor
            </span>
          )}
        </button>

        <StepTypePicker
          value={stepType}
          onChange={setStepType}
          disabled={isExternallyManaged}
          showLabel={!isNarrow}
        />

        {/* Center: Enable toggle + Mode text (clickable to edit name) + token count */}
        <div className="flex items-center justify-center flex-1 gap-1 min-w-0">
          {!isExternallyManaged && (
            <WorkflowVariableValue
              value={isBulkMode ? undefined : stepEnabled}
              label="Enabled"
              onClear={() => setStepEnabled(true)}
            >
              <button
                type="button"
                onClick={() =>
                  setStepEnabled(enabledMixed ? false : !bulkEnabled)
                }
                disabled={isBulkMode && !bulkCapabilities?.canToggleEnabled}
                title={
                  bulkToggleDisabledReason ??
                  (enabledMixed
                    ? "Steps have mixed enabled states — click to disable all"
                    : bulkEnabled
                      ? "Step is enabled — click to disable"
                      : "Step is disabled — click to enable")
                }
                aria-label={
                  enabledMixed
                    ? "Mixed step enabled state"
                    : bulkEnabled
                      ? "Disable step"
                      : "Enable step"
                }
                aria-pressed={!enabledMixed && !bulkEnabled}
                className={`icon-btn cy-section-header-btn ${
                  !enabledMixed && !bulkEnabled
                    ? "text-warning-fg hover:text-warning-fg cursor-pointer"
                    : "text-description-fg hover:text-foreground cursor-pointer"
                }`}
              >
                <Icon
                  name={
                    enabledMixed
                      ? "remove"
                      : bulkEnabled
                        ? "codicon-check"
                        : "codicon-circle-slash"
                  }
                  className="text-sm"
                />
              </button>
            </WorkflowVariableValue>
          )}
          {!isExternallyManaged &&
            globalSettings.stepColorMode !== STEP_COLOR_MODES.NONE && (
              <StepColorSwatch
                disabled={
                  isExternallyManaged ||
                  (isBulkMode && !bulkCapabilities?.canEditColor)
                }
              />
            )}
          <span
            data-testid="editor-mode"
            className={`editor-mode-indicator text-center text-xs text-description-fg min-w-0 ${
              showStackedTokens
                ? "flex flex-col items-center leading-tight"
                : "truncate"
            }`}
          >
            {isExternallyManaged ? (
              (externalReadOnlyLabel ?? "Read-only — external run in progress")
            ) : isEditingName ? (
              <input
                ref={nameInputRef}
                type="text"
                value={nameEditValue}
                onChange={(e) => setNameEditValue(e.target.value)}
                onKeyDown={handleNameKeyDown}
                onBlur={saveNameEdit}
                placeholder="Step name (optional)"
                aria-label="Step name"
                className="px-1.5 py-0.5 text-xs bg-input-bg text-input-fg border border-focus-border rounded-sm outline-hidden w-48 max-w-full min-w-0"
                style={{ boxShadow: "0 0 0 1px var(--vscode-focusBorder)" }}
              />
            ) : (
              <button
                type="button"
                className={`max-w-full appearance-none truncate border-0 bg-transparent p-0 text-left font-inherit text-inherit transition-colors hover:text-foreground${!isBulkMode && !stepEnabled ? " italic" : ""}`}
                onClick={isBulkMode ? undefined : startNameEditing}
                disabled={isBulkMode}
                title="Click to set prompt name"
                aria-label="Set prompt name"
              >
                {getModeText()}
              </button>
            )}
            {!isEditingName &&
              (!isBulkMode && !stepEnabled ? (
                <>
                  {" — "}
                  <span className="italic text-warning-fg">disabled</span>
                </>
              ) : isPromptContent ? (
                <>
                  {!showStackedTokens && " — "}
                  <PromptTokenCount
                    tokenCount={tokenCount}
                    compact={isNarrow}
                  />
                </>
              ) : null)}
          </span>
        </div>

        {/* Right: execution mode, Git ignore toggle, then the step actions
            (… menu when compact, which also takes the other two when
            minimal) last, as VS Code puts "More Actions" at the end of a
            title bar. */}
        {/* A workflow step has no execution mode of its own: a file child
            runs with the mode its own file resolves, so the picker is hidden.
            An inline prompt is the step it wraps and keeps its own
            `executionMode`, which this picker edits. */}
        {showExecutionMode && !isMinimal && <ExecutionModeQuickPicker />}
        {!isExternallyManaged && !isMinimal && (
          <IconToggleButton
            active={globalSettings.respectGitignore}
            onToggle={handleRespectGitignoreChange}
            activeIcon={GITIGNORE_TOGGLE.activeIcon}
            inactiveIcon={GITIGNORE_TOGGLE.inactiveIcon}
            activeTooltip="Respecting .gitignore for completions"
            inactiveTooltip="All files included for completions (ignoring .gitignore)"
            ariaLabel={GITIGNORE_TOGGLE.label}
            className="icon-btn cy-section-header-btn"
          />
        )}
        <EditorStepActions
          collapsed={isCompact}
          isBulkMode={isBulkMode}
          isExternallyManaged={isExternallyManaged}
          externalReadOnlyLabel={externalReadOnlyLabel}
          promptFileAction={isPromptMode ? promptFileAction : null}
          leadingMenuEntries={minimalMenuEntries}
        />
      </div>

      {presetTarget && (
        <StatusBanner
          tone={STATUS_BANNER_TONES.INFO}
          icon="bookmark"
          aria-label={presetEditorBanner(presetTarget)}
        >
          {presetEditorBanner(presetTarget)}
        </StatusBanner>
      )}

      {editedLinkedStep && !presetTarget && (
        <LinkedStepBanner state={editedLinkedStep.state} />
      )}

      {selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT &&
        isPromptMode &&
        replyContext && (
          <StatusBanner
            tone={STATUS_BANNER_TONES.INFO}
            icon="reply"
            aria-label={`Replying to ${HARNESS_DISPLAY_NAMES[replyContext.harness]} session ${replyContext.sessionId} (${replyContext.sourceLabel})`}
            narrowChildren={
              <>
                Replying to {HARNESS_DISPLAY_NAMES[replyContext.harness]} ·{" "}
                {replySessionId}
              </>
            }
            action={{
              label: "Cancel",
              onClick: cancelReplyToStep,
              "aria-label": "Cancel reply",
            }}
          >
            Replying to {HARNESS_DISPLAY_NAMES[replyContext.harness]} session{" "}
            {replySessionId}
            <span className="ml-1 opacity-70">
              ({replyContext.sourceLabel})
            </span>
          </StatusBanner>
        )}

      {/* Content area */}
      <div className="prompt-editor-wrapper flex flex-1 min-h-0 overflow-hidden relative">
        <StepEditor
          isExternallyManaged={isExternallyManaged}
          isBulkMode={isBulkMode}
          bulkPlaceholder={bulkPlaceholder}
          canBulkUpdate={bulkUpdateAllowed}
          bulkUpdateDisabledReason={bulkUpdateDisabledReason}
          canBulkEditPromptProperties={Boolean(
            bulkCapabilities?.canEditPromptProperties
          )}
          bulkPropertyDisabledReason={bulkPromptPropertyDisabledReason}
          bulkHarnessOptionsDisabled={bulkHarnessOptionsDisabled}
          externalReadOnlyLabel={externalReadOnlyLabel}
          onPromptFileActionChange={setPromptFileAction}
          onPromptFileContentChange={setPromptFileContent}
        />
      </div>
    </section>
  );
};

EditorSectionInner.displayName = "EditorSection";

export const EditorSection = React.memo(EditorSectionInner);
