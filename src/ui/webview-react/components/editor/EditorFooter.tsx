import { useEditedLinkedStep } from "@hooks/useEditedLinkedStep";
import React, { useCallback } from "react";
import { useElementNarrow } from "../../hooks/useElementNarrow";
import { HarnessQuickPicker } from "./HarnessQuickPicker";
import { ModelQuickPicker } from "./ModelQuickPicker";
import { AgentQuickPicker } from "./AgentQuickPicker";
import { SkillsQuickPicker } from "./SkillsQuickPicker";
import { PermissionsQuickPicker } from "./PermissionsQuickPicker";
import { ContextQuickPicker } from "./ContextQuickPicker";
import { DrawerTabBar } from "../shared/DrawerTabBar";
import type { DrawerPage } from "../../types/drawerPages";
import type { HarnessId } from "../../types/messages";
import type { TabIconOverride } from "../shared/tabBadgeUtils";
import { useEditorStore } from "../../store/editorStore";
import {
  BULK_EDIT_DISABLED_REASONS,
  PANEL_SHORTCUT_TARGETS,
} from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { useIsViewingInlineProjection } from "../../hooks/useIsViewingInlineProjection";
import { Icon } from "../shared/Icon";
import { ParallelStepsIcon } from "../shared/ParallelStepsIcon";
import { SplitButton } from "../shared/SplitButton";
import { isPromptEditorStepType } from "@utils/stepDraftContent";
import type {
  RunDispatchTarget,
  SteerDispatchTarget,
} from "../../hooks/useRunDispatchTargets";

/**
 * The footer's row height, as a CSS length. It is a custom property because it
 * grows on touchscreens (`pointer: coarse`, see globals.css).
 */
export const EDITOR_FOOTER_HEIGHT = "var(--cy-editor-footer-height)";

/**
 * Footer width (px) below which the Run split button drops its chevron.
 * `MobileFooterNav` reads the same threshold to keep its edge buttons aligned
 * with that button's left edge.
 */
export const EDITOR_FOOTER_SMALL_WIDTH = 400;

interface EditorFooterProps {
  isEditMode: boolean;
  isFinalStepMode?: boolean;
  /** A step preset is open: the button reads Save and there is no Delete. */
  isPresetMode?: boolean;
  /** Why a preset cannot be saved to its source (preset mode only). */
  presetSaveBlockedReason?: string;
  isBulkMode?: boolean;
  canBulkUpdate?: boolean;
  bulkUpdateDisabledReason?: string;
  canBulkEditPromptProperties?: boolean;
  bulkPropertyDisabledReason?: string;
  bulkHarnessOptionsDisabled?: boolean;
  isPromptCompleted: boolean;
  /** True when the selected prompt's status is SENT or RUNNING (prevents Update) */
  isPromptBeingSent: boolean;
  /** True when the selected prompt's status is RUNNING specifically (prevents Delete) */
  isPromptActivelyRunning: boolean;
  hasContent: boolean;
  hasPendingPrompts: boolean;
  runButtonText: string;
  runButtonTooltip: string;
  queueButtonTooltip: string;
  onRun: () => void;
  /** Why Run is off while Queue stays open (a joined child's root is executing); unset when Run is allowed. */
  runBlockedReason?: string;
  /** A joined child's run-mode frame: Run appends and continues the child, with no Run menu. */
  isRunModeFrame?: boolean;
  onRunInParallel: () => void;
  onRunInNewWorkflow: () => void;
  onSendSteerMessage: (sessionId: string) => void;
  runInParallelTarget: RunDispatchTarget;
  newWorkflowTarget: RunDispatchTarget;
  /** One Run-menu item per live steer destination. */
  steerTargets: SteerDispatchTarget[];
  onQueue: () => void;
  onUpdate: () => void;
  onDelete: () => void;
  onCancel: () => void;
  onToggleProperties: () => void;
  propertiesOpen: boolean;
  /** When true, all edit actions are disabled (CLI watch mode). */
  isExternallyManaged?: boolean;
  externalReadOnlyLabel?: string;
  /** Active tab page in the properties drawer — drives the inline DrawerTabBar */
  drawerActivePage: DrawerPage;
  onDrawerTabChange: (page: DrawerPage) => void;
  drawerHarnessId: HarnessId;
  drawerTabOverrides?: Partial<Record<DrawerPage, TabIconOverride>>;
}

/**
 * EditorFooter - Bottom bar of the prompt editor
 *
 * Features:
 * - Token count display (left side)
 * - Properties drawer toggle button
 * - Action buttons based on mode:
 *   - New mode: Run, Queue buttons
 *   - Edit mode: Update, Delete, Cancel buttons
 * - Proper enable/disable states
 */
export const EditorFooter: React.FC<EditorFooterProps> = ({
  isEditMode,
  isFinalStepMode = false,
  isPresetMode = false,
  presetSaveBlockedReason,
  isBulkMode = false,
  canBulkUpdate = false,
  bulkUpdateDisabledReason,
  canBulkEditPromptProperties = false,
  bulkPropertyDisabledReason,
  bulkHarnessOptionsDisabled = false,
  isPromptCompleted,
  isPromptBeingSent,
  isPromptActivelyRunning,
  hasContent,
  hasPendingPrompts: _hasPendingPrompts, // Reserved for future use
  runButtonText,
  runButtonTooltip,
  queueButtonTooltip,
  onRun,
  runBlockedReason,
  isRunModeFrame = false,
  onRunInParallel,
  onRunInNewWorkflow,
  onSendSteerMessage,
  runInParallelTarget,
  newWorkflowTarget,
  steerTargets,
  onQueue,
  onUpdate,
  onDelete,
  onCancel,
  onToggleProperties,
  propertiesOpen,
  isExternallyManaged = false,
  externalReadOnlyLabel,
  drawerActivePage,
  onDrawerTabChange,
  drawerHarnessId,
  drawerTabOverrides,
}) => {
  // A definition projection serves EXECUTE_PROMPT's queue action only (it
  // appends a step to the inline workflow); the host refuses Run, so Run and
  // its menu are hidden. A joined child's run-mode frame also serves Run
  // (append and continue the child), without the menu: steering, parallel and
  // new-workflow runs all act on the bound parent.
  const viewingInlineProjection = useIsViewingInlineProjection();
  const isInlineProjection = viewingInlineProjection;
  const [footerRef, isMediumWidth] = useElementNarrow(768);
  const [footerRefSmall, isSmallWidth] = useElementNarrow(
    EDITOR_FOOTER_SMALL_WIDTH
  );
  // Must be a stable identity: an inline arrow here is a new function every
  // render, so React detaches and re-attaches it each time, which tears down
  // and rebuilds both ResizeObservers and re-measures on every render.
  const mergedFooterRef = useCallback(
    (node: HTMLDivElement | null) => {
      footerRef(node);
      footerRefSmall(node);
    },
    [footerRef, footerRefSmall]
  );
  const stepType = useEditorStore((s) => s.stepType);
  // Properties, quick pickers and the drawer tab bar are prompt-only.
  const isPromptMode = isPromptEditorStepType(stepType);
  // Model, agent, skills and permissions all draw their options from the
  // effective harness, so they share one gate.
  // A linked step's preset content (harness, model, session…) is read-only.
  const linkedContentLocked = useEditedLinkedStep()?.contentLocked === true;
  const harnessScopedPickerDisabled =
    isExternallyManaged ||
    linkedContentLocked ||
    (isBulkMode &&
      (!canBulkEditPromptProperties || bulkHarnessOptionsDisabled));
  const harnessScopedPickerDisabledReason = bulkHarnessOptionsDisabled
    ? BULK_EDIT_DISABLED_REASONS.HARNESS_REQUIRED
    : bulkPropertyDisabledReason;

  return (
    <div
      ref={mergedFooterRef}
      /* cy-no-select: all controls, same as `Header`. The quick pickers portal
         their popups to document.body, so popup content sits outside this
         subtree and stays selectable. */
      className="editor-footer cy-no-select shrink-0 flex items-center gap-1 px-3 border-t border-panel-border bg-sidebar-bg"
      style={{ height: EDITOR_FOOTER_HEIGHT }}
    >
      {/* Properties toggle button — prompt mode only */}
      {isPromptMode && (
        <button
          className={`btn-properties shrink-0 px-2 py-1 text-xs rounded-sm flex items-center gap-1 transition-colors ${
            propertiesOpen
              ? "bg-btn-secondary-bg text-btn-secondary-fg"
              : "hover:bg-list-hover-bg text-foreground"
          }`}
          onClick={onToggleProperties}
          disabled={isBulkMode}
          title={withPanelShortcutHint(
            "Toggle prompt properties",
            PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES
          )}
          aria-label="Toggle prompt properties"
        >
          <Icon name="settings" />
          {!isMediumWidth && <span>Properties</span>}
          {!isMediumWidth && (
            <Icon
              name={
                propertiesOpen ? "codicon-chevron-down" : "codicon-chevron-up"
              }
            />
          )}
        </button>
      )}

      {/* Swappable zone: quick pickers ↔ DrawerTabBar — prompt mode only */}
      {isPromptMode && (
        <div className="relative flex-1 min-w-0 self-stretch overflow-hidden">
          {/* Quick pickers — unified layout, exits upward as a single unit */}
          <div
            className={`absolute inset-0 flex items-center justify-between transition-all duration-300 ${
              propertiesOpen
                ? "-translate-y-3 opacity-0 pointer-events-none"
                : "translate-y-0 opacity-100"
            }`}
          >
            <div className="flex items-center gap-1">
              <HarnessQuickPicker
                isNarrow={isMediumWidth}
                showLabel={!isMediumWidth}
                disabled={
                  isExternallyManaged ||
                  linkedContentLocked ||
                  (isBulkMode && !canBulkEditPromptProperties)
                }
                disabledReason={bulkPropertyDisabledReason}
              />
              <ModelQuickPicker
                isNarrow={isMediumWidth}
                showLabel={!isMediumWidth}
                disabled={harnessScopedPickerDisabled}
                disabledReason={harnessScopedPickerDisabledReason}
              />
              <AgentQuickPicker
                isNarrow={isMediumWidth}
                showLabel={!isMediumWidth}
                disabled={harnessScopedPickerDisabled}
                disabledReason={harnessScopedPickerDisabledReason}
              />
              <SkillsQuickPicker
                isNarrow={isMediumWidth}
                showLabel={!isMediumWidth}
                disabled={harnessScopedPickerDisabled}
                disabledReason={harnessScopedPickerDisabledReason}
              />
            </div>
            {!(isEditMode && isSmallWidth) && (
              <div className="flex items-center gap-1">
                <PermissionsQuickPicker
                  isNarrow={isMediumWidth}
                  showLabel={!isMediumWidth}
                  disabled={harnessScopedPickerDisabled}
                  disabledReason={harnessScopedPickerDisabledReason}
                />
                <ContextQuickPicker
                  isNarrow={isMediumWidth}
                  showLabel={!isMediumWidth}
                  disabled={
                    isExternallyManaged || linkedContentLocked || isBulkMode
                  }
                  disabledReason={
                    bulkPropertyDisabledReason ??
                    "Resume Session cannot be edited for multiple steps."
                  }
                />
              </div>
            )}
          </div>

          {/* DrawerTabBar — independent full-width layer, enters from below */}
          <div
            className={`absolute inset-0 flex items-center transition-all duration-300 ${
              propertiesOpen
                ? "translate-y-0 opacity-100"
                : "translate-y-3 opacity-0 pointer-events-none"
            }`}
          >
            <DrawerTabBar
              activeTab={drawerActivePage}
              onTabChange={onDrawerTabChange}
              ariaLabel="Prompt properties"
              harnessId={drawerHarnessId}
              isNarrow={isMediumWidth}
              tabOverrides={drawerTabOverrides}
              className="flex items-center w-full h-full"
            />
          </div>
        </div>
      )}

      {/* Spacer for the other modes — pushes action buttons to the right */}
      {!isPromptMode && <div className="flex-1" />}

      {/* Action buttons — always visible */}
      <div className="flex items-center gap-2 shrink-0 ml-1 pl-2 border-l border-panel-border">
        {isEditMode ? (
          // Edit mode buttons
          <>
            <button
              className="btn-editor-cancel border border-btn-border px-3 py-1 text-xs rounded-sm flex items-center gap-1 bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              onClick={onCancel}
              disabled={isExternallyManaged}
              aria-label="Cancel"
              title={
                isExternallyManaged
                  ? (externalReadOnlyLabel ?? "Read-only — external run")
                  : "Cancel editing and return to new prompt mode"
              }
            >
              <Icon name="close" />
              {!isMediumWidth && <span className="btn-text">Cancel</span>}
            </button>

            <button
              className="btn-editor-update border border-btn-border px-3 py-1 text-xs rounded-sm flex items-center gap-1 bg-btn-bg text-btn-fg hover:bg-btn-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              onClick={onUpdate}
              disabled={
                isExternallyManaged ||
                (isPresetMode && presetSaveBlockedReason !== undefined) ||
                (isBulkMode ? !canBulkUpdate : !hasContent || isPromptBeingSent)
              }
              aria-label={isPresetMode ? "Save" : "Update"}
              title={
                isExternallyManaged
                  ? (externalReadOnlyLabel ?? "Read-only — external run")
                  : isPresetMode
                    ? (presetSaveBlockedReason ?? "Save the step to the preset")
                    : isBulkMode && !canBulkUpdate
                      ? (bulkUpdateDisabledReason ??
                        "Make an editable change before updating")
                      : isPromptBeingSent
                        ? "Cannot update a prompt that is currently being sent"
                        : isPromptCompleted
                          ? "Update prompt and reset execution to this step"
                          : "Update prompt in queue"
              }
            >
              <Icon name="check" />
              {!isMediumWidth && (
                <span className="btn-text">
                  {isPresetMode ? "Save" : "Update"}
                </span>
              )}
            </button>

            {!isPresetMode && (
              <button
                className="btn-editor-delete border border-btn-border px-3 py-1 text-xs rounded-sm flex items-center gap-1 bg-terminal-ansiRed text-terminal-foreground hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                onClick={onDelete}
                disabled={
                  isExternallyManaged || isBulkMode || isPromptActivelyRunning
                }
                aria-label={isFinalStepMode ? "Disable" : "Delete"}
                title={
                  isExternallyManaged
                    ? (externalReadOnlyLabel ?? "Read-only — external run")
                    : isBulkMode
                      ? "Delete steps from the context menu"
                      : isFinalStepMode
                        ? "Disable final step"
                        : isPromptActivelyRunning
                          ? "Cannot delete a prompt that is currently running"
                          : "Delete prompt from queue"
                }
              >
                <Icon name="trash" />
                {!isMediumWidth && (
                  <span className="btn-text">
                    {isFinalStepMode ? "Disable" : "Delete"}
                  </span>
                )}
              </button>
            )}
          </>
        ) : (
          // New prompt mode buttons
          <>
            <button
              className="btn-editor-queue border border-btn-border px-3 py-1 text-xs rounded-sm flex items-center gap-1 bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              onClick={onQueue}
              disabled={isExternallyManaged || isBulkMode || !hasContent}
              aria-label="Queue"
              title={
                isExternallyManaged
                  ? (externalReadOnlyLabel ?? "Read-only — external run")
                  : queueButtonTooltip
              }
            >
              <Icon name="add" />
              {!isMediumWidth && <span className="btn-text">Queue</span>}
            </button>

            {isRunModeFrame && (
              // No Run menu: steering, parallel and new-workflow runs all act
              // on the bound parent, so a child's frame offers the one action.
              <button
                className="btn-editor-run border border-btn-border px-3 py-1 text-xs rounded-sm flex items-center gap-1 bg-btn-bg text-btn-fg hover:bg-btn-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                onClick={onRun}
                disabled={
                  isExternallyManaged ||
                  isBulkMode ||
                  !hasContent ||
                  runBlockedReason !== undefined
                }
                aria-label="Run"
                title={
                  isExternallyManaged
                    ? (externalReadOnlyLabel ?? "Read-only — external run")
                    : (runBlockedReason ?? runButtonTooltip)
                }
              >
                <Icon name="send" />
                {!isMediumWidth && (
                  <span className="btn-text">{runButtonText}</span>
                )}
              </button>
            )}

            {!isInlineProjection && !isRunModeFrame && (
              <SplitButton
                mainLabel={
                  <>
                    <Icon name="send" />
                    {!isMediumWidth && (
                      <span className="btn-text">{runButtonText}</span>
                    )}
                  </>
                }
                mainAction={onRun}
                mainAriaLabel="Run"
                mainTitle={
                  isExternallyManaged
                    ? (externalReadOnlyLabel ?? "Read-only — external run")
                    : runButtonTooltip
                }
                disabled={isExternallyManaged || isBulkMode || !hasContent}
                mainClassName="btn-editor-run"
                dropdownClassName="btn-editor-run-menu"
                size="compact"
                menuPlacement="top"
                portal
                hideMenuButton={isSmallWidth}
                options={[
                  ...steerTargets.map((steerTarget) => ({
                    label: steerTarget.label,
                    value: steerTarget.sessionId
                      ? `sendSteerMessage:${steerTarget.sessionId}`
                      : "sendSteerMessage",
                    onClick: () => {
                      if (steerTarget.sessionId) {
                        onSendSteerMessage(steerTarget.sessionId);
                      }
                    },
                    disabled:
                      isExternallyManaged ||
                      !hasContent ||
                      !steerTarget.enabled ||
                      !steerTarget.sessionId,
                    title: isExternallyManaged
                      ? (externalReadOnlyLabel ?? "Read-only — external run")
                      : !hasContent
                        ? "Enter a prompt first"
                        : steerTarget.title,
                    icon: <Icon name="arrow-up" />,
                  })),
                  {
                    label: "Run in Parallel",
                    value: "runInParallel",
                    onClick: onRunInParallel,
                    disabled:
                      isExternallyManaged ||
                      !hasContent ||
                      !runInParallelTarget.enabled,
                    title: isExternallyManaged
                      ? (externalReadOnlyLabel ?? "Read-only — external run")
                      : !hasContent
                        ? "Enter a prompt first"
                        : runInParallelTarget.title,
                    icon: <ParallelStepsIcon />,
                  },
                  {
                    label: "",
                    value: "runMenuDivider",
                    onClick: () => undefined,
                    divider: true,
                  },
                  {
                    label: "Run in New Workflow",
                    value: "runInNewWorkflow",
                    onClick: onRunInNewWorkflow,
                    disabled:
                      isExternallyManaged ||
                      !hasContent ||
                      !newWorkflowTarget.enabled,
                    title: isExternallyManaged
                      ? (externalReadOnlyLabel ?? "Read-only — external run")
                      : !hasContent
                        ? "Enter a prompt first"
                        : newWorkflowTarget.title,
                    icon: <Icon name="empty-window" />,
                  },
                ]}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
};
