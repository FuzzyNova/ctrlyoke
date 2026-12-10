import React, { useCallback, useRef, useState } from "react";
import { useEditorStore } from "../../store/editorStore";
import { useWorkflowStore } from "../../store/workflowStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useSaveStepPresetStore } from "../../store/saveStepPresetStore";
import { useVsCodeApi } from "../../hooks/useVsCodeApi";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_STATUS,
} from "../../types/messages";
import { postWorkflowDefinitionMutation } from "../../utils/workflowMutation";
import { getExecutionPreviewEditorSnapshot } from "../../utils/executionPreview";
import { ConfirmDeleteOperationModal } from "../shared/ConfirmDeleteOperationModal";
import {
  ContextMenu,
  isDividerEntry,
  type ContextMenuEntry,
} from "../shared/ContextMenu";
import { Icon } from "../shared/Icon";
import type { PromptFileAction } from "./StepEditor";

const HEADER_BUTTON_CLASS = "icon-btn cy-section-header-btn";

/** One step action, drawn as a header icon or as a row of the … menu. */
interface StepAction {
  key: string;
  label: string;
  icon: string;
  disabled: boolean;
  /** Tooltip; while disabled it says why. */
  title: string;
  danger?: boolean;
  onClick: () => void;
}

interface EditorStepActionsProps {
  /** Fold the actions into one … menu (the header's compact tier). */
  collapsed: boolean;
  isBulkMode: boolean;
  /** When true the step is read-only (CLI watch mode, an executed step). */
  isExternallyManaged: boolean;
  externalReadOnlyLabel?: string;
  /** Convert to / Open prompt file, for a prompt step; null otherwise. */
  promptFileAction: PromptFileAction | null;
  /**
   * Other header controls folded into the menu ahead of the step actions
   * (the header's minimal tier). Non-empty, the menu always shows.
   */
  leadingMenuEntries?: readonly ContextMenuEntry[];
}

const STEP_ACTIONS_LABEL = "Step actions";
const EDITOR_ACTIONS_LABEL = "Editor actions";

/**
 * The editor header's actions on the step itself: Save as preset, Convert
 * to / Open prompt file, and Delete (Disable for the final step). Wide, they
 * are icons; at the compact tier they fold into one … Step actions menu, or
 * stay a plain icon when only one applies. At the minimal tier the header's
 * other controls (`leadingMenuEntries`) join that menu above a divider. Delete
 * sits here rather than beside Update so the footer's rightmost button always
 * commits.
 */
export const EditorStepActions: React.FC<EditorStepActionsProps> = ({
  collapsed,
  isBulkMode,
  isExternallyManaged,
  externalReadOnlyLabel,
  promptFileAction,
  leadingMenuEntries = [],
}) => {
  const selectionTarget = useEditorStore((s) => s.selectionTarget);
  const cancelEdit = useEditorStore((s) => s.cancelEdit);
  const hasContent = useEditorStore((s) => s.hasContent());
  const selectedStatus = useWorkflowStore((s) =>
    selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
      ? (s.steps[selectionTarget.index] as { status?: string } | undefined)
          ?.status
      : selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? s.finalStepStatus
        : undefined
  );
  const confirmDelete = useSettingsStore(
    (s) => s.globalSettings.confirmDeleteOperations
  );
  const vscode = useVsCodeApi();
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const menuWasOpenOnPointerDown = useRef(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);

  const isQueueStep = selectionTarget.kind === FINAL_STEP_PHASES.QUEUE;
  const isFinalStep = selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP;
  const queueIndex = isQueueStep ? selectionTarget.index : undefined;

  const deleteStep = useCallback(() => {
    if (queueIndex !== undefined) {
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.DELETE_PROMPT,
        indices: [queueIndex],
      });
    } else {
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
        finalStep: null,
      });
    }
    setShowDeleteModal(false);
    cancelEdit();
  }, [queueIndex, vscode, cancelEdit]);

  const actions: StepAction[] = [];
  // A preset being edited is saved with the footer's Save, not as a new
  // preset; a bulk selection has no single step to act on.
  if (!isBulkMode && selectionTarget.kind !== EDITOR_TARGET_KINDS.PRESET) {
    actions.push({
      key: "save-as-preset",
      label: "Save as preset",
      icon: "save-as",
      disabled: !hasContent,
      title: hasContent
        ? "Save as preset"
        : "Write the step before saving it as a preset",
      // Saves what the editor shows now, unsaved edits included.
      onClick: () => {
        const snapshot = getExecutionPreviewEditorSnapshot();
        if (snapshot) useSaveStepPresetStore.getState().open(snapshot.step);
      },
    });
  }
  if (!isBulkMode && !isExternallyManaged && promptFileAction) {
    actions.push({
      key: "prompt-file",
      label: promptFileAction.tooltip,
      icon: promptFileAction.icon,
      disabled: promptFileAction.disabled,
      title: promptFileAction.tooltip,
      onClick: promptFileAction.onClick,
    });
  }
  if (!isBulkMode && (isQueueStep || isFinalStep)) {
    const isRunning = selectedStatus === STEP_STATUS.RUNNING;
    const label = isFinalStep ? "Disable final step" : "Delete step";
    actions.push({
      key: "delete",
      label,
      icon: "trash",
      disabled: isExternallyManaged || isRunning,
      title: isExternallyManaged
        ? (externalReadOnlyLabel ?? "Read-only — external run")
        : isRunning
          ? "Cannot delete a step that is currently running"
          : label,
      danger: true,
      onClick: () => {
        if (confirmDelete) setShowDeleteModal(true);
        else deleteStep();
      },
    });
  }

  const renderIcon = (action: StepAction) => (
    <button
      key={action.key}
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      title={action.title}
      aria-label={action.label}
      // Red while enabled, as the menu's danger row; a disabled Delete greys
      // out like the other actions.
      className={`${HEADER_BUTTON_CLASS}${
        action.danger && !action.disabled
          ? " text-error-fg hover:text-error-fg"
          : ""
      }`}
    >
      <Icon name={action.icon} className="codicon-lg" />
    </button>
  );

  const openMenu = () => {
    const rect = menuTriggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // ContextMenu clamps to the viewport, so a right-edge trigger still fits.
    setMenuAnchor({ x: rect.left, y: rect.bottom + 2 });
  };

  const showMenu =
    leadingMenuEntries.length > 0 || (collapsed && actions.length > 1);
  const menuLabel =
    leadingMenuEntries.length > 0 ? EDITOR_ACTIONS_LABEL : STEP_ACTIONS_LABEL;
  const menuItems: ContextMenuEntry[] = [...leadingMenuEntries];
  if (menuItems.length > 0 && actions.length > 0) {
    menuItems.push({ type: "divider" });
  }
  actions.forEach((action) => {
    // Delete stays below a divider, apart from the other actions.
    if (
      action.danger &&
      menuItems.length > 0 &&
      !isDividerEntry(menuItems[menuItems.length - 1])
    ) {
      menuItems.push({ type: "divider" });
    }
    menuItems.push({
      label: action.label,
      icon: action.icon,
      disabled: action.disabled,
      title: action.title,
      disabledTitle: action.title,
      danger: action.danger,
      onClick: action.onClick,
    });
  });

  return (
    <>
      {showMenu ? (
        <button
          ref={menuTriggerRef}
          type="button"
          onPointerDown={() => {
            menuWasOpenOnPointerDown.current = menuAnchor !== null;
          }}
          onClick={() => {
            if (menuWasOpenOnPointerDown.current || menuAnchor)
              setMenuAnchor(null);
            else openMenu();
            menuWasOpenOnPointerDown.current = false;
          }}
          title={menuLabel}
          aria-label={menuLabel}
          aria-haspopup="menu"
          aria-expanded={menuAnchor !== null}
          className={HEADER_BUTTON_CLASS}
        >
          <Icon name="ellipsis" className="codicon-lg" />
        </button>
      ) : (
        actions.map(renderIcon)
      )}
      {menuAnchor && (
        <ContextMenu
          {...menuAnchor}
          label={menuLabel}
          items={menuItems}
          onClose={() => setMenuAnchor(null)}
        />
      )}
      {!isBulkMode && (isQueueStep || isFinalStep) && (
        <ConfirmDeleteOperationModal
          isOpen={showDeleteModal}
          onCancel={() => setShowDeleteModal(false)}
          onConfirm={deleteStep}
          title={isFinalStep ? "Disable Final Step" : "Delete Step"}
          message={
            isFinalStep
              ? "Disable final step?"
              : `Are you sure you want to delete step ${(queueIndex ?? 0) + 1}?`
          }
          detail="This action cannot be undone."
        />
      )}
    </>
  );
};
