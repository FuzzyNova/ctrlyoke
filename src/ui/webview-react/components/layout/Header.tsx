import { useShallow } from "zustand/react/shallow";
import React, { useCallback } from "react";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { MESSAGE_TYPES } from "../../types/messages";
import { useVsCodeApi, isStandalone } from "@hooks/useVsCodeApi";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { useIsMobile, useMediaQuery } from "@hooks/useMediaQuery";
import { useIsViewingInlineProjection } from "@hooks/useIsViewingInlineProjection";
import { useWorkflowExecutionControls } from "@hooks/useWorkflowExecutionControls";
import { sendMessage } from "@messaging/sendMessage";
import { WebviewLog } from "@utils/logger";
import { startNewBlankWorkflow } from "@utils/newWorkflow";
import { withPanelShortcutHint } from "@utils/platform";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { WorkflowControls } from "../workflow/WorkflowControls";
import { WorkflowExecutionControls } from "../workflow/WorkflowExecutionControls";
import { WorkflowSwitcher } from "../workflow/WorkflowSwitcher";
import { InlineTestRunConfirmModal } from "../workflow/InlineTestRunConfirmModal";
import { HeaderStatusBanner } from "./HeaderStatusBanner";
import { HeaderOverflowMenu } from "./HeaderOverflowMenu";
import { SaveWorkflowDialog } from "../workflow/SaveWorkflowDialog";
import { ExportRunDialog } from "../workflow/ExportRunDialog";
import { ImportRunDialog } from "../workflow/ImportRunDialog";
import { DuplicateWorkflowDialog } from "../workflow/DuplicateWorkflowDialog";
import { TemplateModal } from "../workflow/TemplateModal";
import { FileBrowserModal } from "../shared/FileBrowserModal";
import { SuffixEditConfirmModal } from "../shared/SuffixEditConfirmModal";
import { UndoRedoControl } from "../shared/UndoRedoControl";
import { NavHistoryControls } from "../shared/NavHistoryControls";
import { DryRunModal } from "../shared/DryRunModal";
import { HEADER_BUTTON_SIZES } from "../../constants";
import { topInlineFrame } from "@utils/viewAddress";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_UI_TEXT,
  PANEL_SHORTCUT_TARGETS,
} from "@root/types/DashboardConstants";
import { ButtonGroupButton } from "../shared/ButtonGroupButton";
import { UpdateDialog } from "../shared/UpdateDialog";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import { getUpdateIndicator } from "@utils/updateDialogText";

let saveRequestSequence = 0;

function nextSaveRequestId(): string {
  saveRequestSequence += 1;
  return `save-${Date.now()}-${saveRequestSequence}`;
}

/**
 * Header Component
 *
 * Button groups (left → right by role):
 *   [action controls] — Save · Undo/Redo (history chevron) — mutate the workflow; sit with WorkflowControls.
 *   [execution]       — Run · Pause/Resume · Stop — the primary controls, centered.
 *   [app navigation]  — Update · Search · Workspace Explorer · Settings — each opens a view; Settings in the corner.
 *
 * Layout (three tiers):
 *   Wide (lg+):     ([WorkflowControls label][action] left) [spacer] [forward/back] [WorkflowSwitcher] [execution] [spacer] ([app nav] right)
 *   Medium (sm–lg): ([WorkflowControls icon][action] left)  ([forward/back][WorkflowSwitcher][execution] center lane) ([app nav] right)
 *   Narrow (< sm):  ([WorkflowControls icon] left) ([WorkflowSwitcher] filling the middle) ([…] right)
 *
 * On narrow layouts the header is one row. The … menu (`HeaderOverflowMenu`)
 * holds the action controls, Back/Forward and the app navigation, in the wide
 * header's order, and `MobileFooterNav` (rendered by App below the content)
 * holds the Steps pull, the execution controls and the Workflow Properties pull.
 *
 * Grid: up to lg the header is [auto · minmax(0,1fr) · auto]. At lg+ it expands to
 * [auto · minmax(0,1fr) · auto · minmax(0,500px) · auto · minmax(0,1fr) · auto].
 * The two flexible spacer tracks isolate the centered controls from the left and right groups, while the
 * dedicated nav/status/run tracks keep the status anchored to the page center and aligned with its dropdown.
 * Medium and Wide share desktop button sizing (HEADER_BUTTON_SIZES.default), but below lg the
 * WorkflowControls split button stays icon-first (plus + chevron only) to preserve room for the centered
 * status. forward/back (NavHistoryControls) is hidden in the header below md.
 *
 * Stateful children (WorkflowSwitcher, the execution controls, the action controls' UndoRedoControl)
 * mount in exactly one tier, gated by the same breakpoints via matchMedia.
 */
export const Header: React.FC = () => {
  const vscode = useVsCodeApi();
  const isMobile = useIsMobile();
  const isWideLayout = useMediaQuery("(min-width: 1024px)");
  const isMediumLayout = !isMobile && !isWideLayout;
  const btnSize = isMobile
    ? HEADER_BUTTON_SIZES.touch
    : HEADER_BUTTON_SIZES.default;
  const workspaceViewerOpen = useWorkspaceViewerStore((s) => s.isOpen);
  const toggleWorkspaceViewer = useWorkspaceViewerStore((s) => s.toggle);
  const updateStatus = useUpdateCheckStore((state) => state.status);
  const serverUpdateState = useUpdateCheckStore(
    (state) => state.serverUpdateState
  );
  const serverUpdateStarting = useUpdateCheckStore(
    (state) => state.serverUpdateStarting
  );
  const updateDialogOpen = useUpdateCheckStore((state) => state.dialogOpen);
  const openUpdateDialog = useUpdateCheckStore((state) => state.openDialog);
  const update = getUpdateIndicator(
    updateStatus?.evaluation,
    serverUpdateState,
    serverUpdateStarting
  );
  const { fileName, executionState } = useWorkflowStore(
    useShallow((state) => ({
      fileName: state.fileName,
      executionState: state.executionState,
    }))
  );
  const {
    displayedViewAddress,
    pendingRewind,
    viewingDeletedWorkflow,
    newWorkflowModalOpen,
    closeNewWorkflowModal,
    globalSettingsOpen,
    isHistorySearchOpen,
    toggleGlobalSettings,
    toggleHistorySearch,
    suffixEditConfirmation,
    setSuffixEditConfirmation,
  } = useUiStore();
  // An open inline workflow or Test run shows its trail in the breadcrumb bar
  // (`HeaderStatusBanner`), so the switcher stays available in every view.
  const isInlineProjectionOpen = useIsViewingInlineProjection();
  const topFrame = useUiStore(topInlineFrame);
  const execution = useWorkflowExecutionControls();
  const {
    controls: { isRunning, isPausing, isPaused, isCancelling, slot2 },
    handleSlotAction,
    postViewedRunAction,
    isLineageReadOnly,
    isViewingDeletedWorkflow,
    isSystemGeneratedWorkflow,
  } = execution;
  const titleControl = (className: string): React.ReactNode => (
    <WorkflowSwitcher className={className} />
  );
  const executionControls = (
    <WorkflowExecutionControls model={execution} btnSize={btnSize} />
  );

  const hasFile = fileName !== null;

  // Save always writes a copy of what is shown, never touching the files the
  // workflow runs from: inside an inline workflow or a sub-workflow run, a
  // standalone copy of that sub-workflow (the parent is not changed). A frame
  // whose wrapper the parent does not hold yet has nothing to copy. The button
  // stays in place in every view so the header never reflows.
  const saveAddress = isInlineProjectionOpen
    ? topFrame?.committed
      ? topFrame.address
      : null
    : displayedViewAddress;
  const canSave = isInlineProjectionOpen
    ? saveAddress !== null &&
      !isViewingDeletedWorkflow &&
      !isSystemGeneratedWorkflow
    : hasFile && !isLineageReadOnly;
  const saveTitle = isViewingDeletedWorkflow
    ? "This workflow has been deleted"
    : isSystemGeneratedWorkflow
      ? "Managed automatically by commit message generation"
      : isInlineProjectionOpen
        ? saveAddress === null
          ? INLINE_PROJECTION_UI_TEXT.SAVE_DISABLED_UNCOMMITTED
          : topFrame?.mode === INLINE_FRAME_MODES.RUN
            ? INLINE_PROJECTION_UI_TEXT.SAVE_RUN_COPY_TOOLTIP
            : INLINE_PROJECTION_UI_TEXT.SAVE_COPY_TOOLTIP
        : hasFile
          ? "Save workflow to file"
          : "Load a workflow to save";

  const handleSave = useCallback(() => {
    if (!canSave || !saveAddress) return;
    vscode.postMessage({
      type: MESSAGE_TYPES.SAVE_WORKFLOW_REQUEST,
      requestId: nextSaveRequestId(),
      address: saveAddress,
    });
  }, [vscode, canSave, saveAddress]);

  const handleDiscardContinuation = useCallback(() => {
    postViewedRunAction(MESSAGE_TYPES.DISCARD_CONTINUATION);
  }, [postViewedRunAction]);

  // Same action as the WorkflowControls "New" button — drops the cached view
  // of the deleted lineage and starts a blank workflow. No "undo" here:
  // REMOVE_WORKFLOW_HISTORY already hard-deleted the backing files by the
  // time this banner appears.
  const handleCloseDeletedWorkflow = useCallback(() => {
    startNewBlankWorkflow(vscode);
  }, [vscode]);

  const handleCancelSuffixEditConfirmation = useCallback(() => {
    setSuffixEditConfirmation(null);
  }, [setSuffixEditConfirmation]);

  const handleConfirmSuffixEditDiscard = useCallback(() => {
    if (!suffixEditConfirmation) return;
    const {
      action,
      address,
      expectedDefinitionRevision,
      expectedDescriptorRevision,
    } = suffixEditConfirmation;
    sendMessage(
      action === MESSAGE_TYPES.START_NEW_RUN_INSTEAD
        ? MESSAGE_TYPES.START_NEW_RUN_INSTEAD
        : MESSAGE_TYPES.DISCARD_CONTINUATION,
      {
        address,
        expectedDefinitionRevision,
        expectedDescriptorRevision,
        confirmEditedSuffix: true,
      }
    );
    setSuffixEditConfirmation(null);
  }, [suffixEditConfirmation, setSuffixEditConfirmation]);

  const handleUndoRedoAction = useCallback(
    (
      action: "undo-click" | "redo-click" | "history-toggle" | "history-jump",
      details: {
        canUndo: boolean;
        canRedo: boolean;
        pastCount: number;
        futureCount: number;
        editingDisabled: boolean;
        historyEntryCount: number;
        isOpen?: boolean;
        undoCount?: number;
      }
    ) => {
      WebviewLog.debug(`[Header] ${action}`, {
        executionState,
        isRunning,
        isPaused,
        isCancelling,
        ...details,
      });
    },
    [executionState, isCancelling, isPaused, isRunning]
  );

  // Action controls — mutate the workflow (Save · Undo/Redo). Shown inline with
  // WorkflowControls from sm up, and in the narrow layout's … menu; only one
  // of the two is ever mounted. History chevron hidden below lg (handled inside
  // UndoRedoControl).
  const actionControls = (
    <div
      className={`cy-button-group ${btnSize.groupContainer}`}
      role="group"
      aria-label="Workflow action controls"
    >
      {/* Save button — writes a copy of what is shown, a sub-workflow included. */}
      <ButtonGroupButton
        icon="save"
        label="Save workflow"
        title={saveTitle}
        onClick={handleSave}
        disabled={!canSave}
        btnSize={btnSize}
      />
      <div className="cy-button-group-divider" />

      <UndoRedoControl
        isRunning={isRunning}
        isPaused={isPaused}
        disabled={isLineageReadOnly}
        embedded
        showHistoryChevronOnDesktopOnly="lg"
        onAction={handleUndoRedoAction}
      />
    </div>
  );

  return (
    <>
      <header className="header cy-no-select grid grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,500px)_auto_minmax(0,1fr)_auto] gap-x-1 items-center sm:px-3 py-1.5 border-b-2 border-panel-border bg-app-bar-bg shrink-0 overflow-visible">
        {/* Left Section: Workflow Controls + action controls — always top-left (col 1) at
            every tier so the workflow picker anchors the corner. */}
        <div className="header-left col-start-1 row-start-1 justify-self-start min-w-0 flex items-center gap-1 sm:gap-2 pl-1 sm:pl-0">
          <WorkflowControls compactUntilLg />
          {!isMobile && actionControls}
        </div>

        {/* Narrow: the WorkflowSwitcher fills the middle track. Mount-gated on isMobile so only
            one tier's (stateful) WorkflowSwitcher ever exists. */}
        <div className="header-status col-start-2 row-start-1 flex sm:hidden min-w-0 items-center">
          {isMobile && titleControl("flex-1 min-w-0")}
        </div>

        {/* Save Workflow Dialog — rendered here for co-location with SaveWorkflowButton */}
        <SaveWorkflowDialog />
        <ExportRunDialog />
        <ImportRunDialog />
        <DuplicateWorkflowDialog />
        <InlineTestRunConfirmModal />

        {/* Template Modal — controlled by uiStore.newWorkflowModalOpen */}
        <TemplateModal
          isOpen={newWorkflowModalOpen}
          onClose={closeNewWorkflowModal}
        />

        {/* File Browser Modal — controlled by uiStore.fileBrowserState; one
            canonical instance shared by every standalone-mode caller. */}
        <FileBrowserModal />

        {/* Suffix-edit discard confirmation — controlled by
            uiStore.suffixEditConfirmation, set when the extension reports that
            a discard-continuation/start-new-run-instead request hit unsaved
            edits to the rewound suffix. */}
        <SuffixEditConfirmModal
          isOpen={suffixEditConfirmation !== null}
          title={
            suffixEditConfirmation?.action ===
            MESSAGE_TYPES.START_NEW_RUN_INSTEAD
              ? "Start New Run Instead"
              : "Discard Continuation"
          }
          message={
            suffixEditConfirmation?.action ===
            MESSAGE_TYPES.START_NEW_RUN_INSTEAD
              ? "Discard continuation edits and start a new run? Your changes to the rewound suffix will be lost."
              : "Discard continuation edits? Your changes to the rewound suffix will be lost."
          }
          confirmLabel={
            suffixEditConfirmation?.action ===
            MESSAGE_TYPES.START_NEW_RUN_INSTEAD
              ? "Start New Run"
              : "Discard Continuation"
          }
          onConfirm={handleConfirmSuffixEditDiscard}
          onCancel={handleCancelSuffixEditConfirmation}
        />

        <DryRunPreview />

        {/* Desktop center lane: medium keeps a shared flex row, while lg+ promotes the centered
            region back into dedicated tracks so WorkflowSwitcher stays perfectly page-centered. */}
        <div className="hidden sm:flex sm:col-start-2 sm:row-start-1 lg:hidden min-w-0 items-center justify-center gap-0">
          <NavHistoryControls className="hidden md:flex shrink-0" />
          {isMediumLayout &&
            titleControl("flex-1 min-w-[200px] max-w-[500px] mr-1")}
          {isMediumLayout && executionControls}
        </div>

        <div className="hidden lg:flex lg:col-start-3 lg:row-start-1 items-center justify-end min-w-0 mr-1">
          <NavHistoryControls className="hidden md:flex shrink-0" />
        </div>

        <div className="hidden lg:flex lg:col-start-4 lg:row-start-1 items-center justify-center min-w-0">
          {isWideLayout && titleControl("w-full min-w-0 max-w-[500px]")}
        </div>

        <div className="hidden lg:flex lg:col-start-5 lg:row-start-1 items-center justify-start min-w-0 ml-1">
          {isWideLayout && executionControls}
        </div>

        {/* Right Section: App navigation — Search / Workspace Explorer / Settings, or the narrow
            layout's … menu that holds them. Top-right at every tier. */}
        <div className="header-nav flex col-start-3 col-end-4 row-start-1 lg:col-start-7 lg:col-end-8 justify-self-end min-w-0 items-center justify-end pr-1 sm:pr-0">
          {isMobile ? (
            <HeaderOverflowMenu
              actionControls={actionControls}
              btnSize={btnSize}
              update={update}
              onOpenUpdate={openUpdateDialog}
            />
          ) : (
            <div
              className={`cy-button-group ${btnSize.groupContainer}`}
              role="group"
              aria-label="App navigation controls"
            >
              {update && (
                <>
                  <ButtonGroupButton
                    icon={update.icon}
                    label={update.label}
                    onClick={openUpdateDialog}
                    spin={update.spin}
                    iconClassName={update.failed ? "text-error-fg" : undefined}
                    btnSize={btnSize}
                  />
                  <div className="cy-button-group-divider" />
                </>
              )}
              {/* Search */}
              <ButtonGroupButton
                icon="search"
                label="Search history"
                title={withPanelShortcutHint(
                  "Search History",
                  PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH
                )}
                onClick={toggleHistorySearch}
                active={isHistorySearchOpen}
                pressed={isHistorySearchOpen}
                btnSize={btnSize}
              />

              {/* Workspace Explorer — standalone (browser) mode only */}
              {isStandalone && (
                <>
                  <div className="cy-button-group-divider" />
                  <ButtonGroupButton
                    icon="files"
                    label="Files and changes"
                    title={withPanelShortcutHint(
                      "Files and changes",
                      PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER
                    )}
                    onClick={toggleWorkspaceViewer}
                    active={workspaceViewerOpen}
                    pressed={workspaceViewerOpen}
                    btnSize={btnSize}
                  />
                </>
              )}

              <div className="cy-button-group-divider" />

              {/* Settings button */}
              <ButtonGroupButton
                icon="settings-gear"
                label="Open settings"
                title={withPanelShortcutHint(
                  "Settings",
                  PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS
                )}
                onClick={toggleGlobalSettings}
                active={globalSettingsOpen}
                pressed={globalSettingsOpen}
                btnSize={btnSize}
              />
            </div>
          )}
        </div>
      </header>
      <UpdateDialog />
      {/* Announces progress while the dialog, which does so itself, is shut. */}
      <div role="status" className="sr-only">
        {!updateDialogOpen && (update?.busy || update?.failed)
          ? update.label
          : ""}
      </div>
      <HeaderStatusBanner
        isPausing={isPausing}
        handleCancelPause={() => handleSlotAction(slot2.action)}
        isViewingDeletedWorkflow={isViewingDeletedWorkflow}
        viewingDeletedWorkflow={viewingDeletedWorkflow}
        handleCloseDeletedWorkflow={handleCloseDeletedWorkflow}
        pendingRewind={pendingRewind}
        displayedViewAddress={displayedViewAddress}
        handleDiscardContinuation={handleDiscardContinuation}
      />
    </>
  );
};

/** The dry-run modal, mounted while a preview scope is set. */
const DryRunPreview: React.FC = () => {
  const dryRunScope = useExecutionPreviewStore((state) => state.scope);
  return dryRunScope ? <DryRunModal scope={dryRunScope} /> : null;
};
