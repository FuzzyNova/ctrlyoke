/**
 * ctrlyoke Message Handler Hook
 *
 * Central message handler that routes messages from the extension to appropriate stores.
 * Migrated from vanilla JS message-router.js to React hook pattern.
 *
 * Features:
 * - Routes all extension messages to Zustand stores
 * - Applies inbound message state changes through centralized handlers
 * - Sets up message listener with proper cleanup
 */
import { pickOutputAttempt } from "@root/utils/OutputAttemptIdentity";
import { resolveFavoriteWorkflowReference } from "@utils/favoriteWorkflowReference";
import { useEffect, useMemo } from "react";
import {
  getVsCodeApi,
  isStandalone,
  panelPageLoadId,
} from "@hooks/useVsCodeApi";
import {
  useWorkflowStore,
  isStepContentEqual,
  type WorkflowStep,
} from "@store/workflowStore";
import {
  normalizeWorkflowProperties,
  useSettingsStore,
  type WorkflowProperties,
} from "@store/settingsStore";
import { useUiStore, type TemplateInfo } from "@store/uiStore";
import { editorTargetKey, useEditorStore } from "@store/editorStore";
import { isSubWorkflowEditorStepType } from "@utils/stepDraftContent";
import { useRunSummaryCacheStore } from "@store/runSummaryCacheStore";
import { useLanguageServerStore } from "@store/languageServerStore";
import {
  MESSAGE_TYPES,
  HOSTED_WORKSPACE_FILE_CHANGED_EVENT,
  EXECUTION_STATES,
  EXECUTION_MODES,
  STEP_STATUS,
  EDITOR_TARGET_KINDS,
  SESSION_KINDS,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  getExecutionPhaseForScriptOutputSource,
  type WorkflowPayloadPropertyKey,
  type ExecutionState,
  type StepStatus,
  type WorkflowSummary,
  type UndoRecordUpdatedMessage,
  type HistorySearchResult,
} from "../types/messages";
import {
  HISTORY_TRASH_ACTIONS,
  WORKFLOW_ACTION_FAILURE_REASONS,
  isTerminalStepStatus,
} from "@root/types/DashboardConstants";
import type {
  OrderedCliHistoryEntry,
  OrderedSubWorkflowHistoryEntry,
  OrderedStatusHistoryEntry,
  OutputExecutionTarget,
} from "@root/types/OutputHistoryTypes";
import type {
  SearchHistoryErrorMessage,
  TerminalSettings,
} from "@root/types/WebviewMessageTypes";
import { WebviewLog } from "@utils/logger";
import {
  isExecutionFinished,
  isWorkflowActive,
  isWorkflowRunning,
} from "@utils/status";
import { useTerminalStore } from "@store/terminalStore";
import { useHarnessFileStore } from "@store/harnessFileStore";
import { useMcpManagerStore } from "@store/mcpManagerStore";
import { useSkillsRegistryStore } from "@store/skillsRegistryStore";
import { useCommunityTemplatesStore } from "@store/communityTemplatesStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { hasPendingAttachmentPlaceholders } from "@utils/pendingAttachments";
import { useHarnessCapabilityStore } from "@store/harnessCapabilityStore";
import { useHistoryTrashStore } from "@store/historyTrashStore";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { receiveRunViewFindResult } from "@utils/runViewRemoteFind";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { expandPagedAggregateEvents } from "@root/utils/RunViewPagedHistory";
import { useHarnessUsageStore } from "@store/harnessUsageStore";
import { useWorkspaceStatsStore } from "@store/workspaceStatsStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { useBatchApprovalStore } from "@store/batchApprovalStore";
import { useChoiceStore } from "@store/choiceStore";
import { terminalRegistry } from "../terminalRegistry";
import { registerTerminalHandlers } from "./terminalMessageHandlers";
import {
  deliversWhileInlineProjectionOpen,
  isRunModeSnapshotReplay,
  markRunModeSnapshotApplied,
  registerInlineProjectionHandlers,
  restoreInlineBaseReturn,
} from "./inlineProjectionMessageHandlers";
import { registerInlineCopyHandlers } from "./inlineCopyMessageHandlers";
import { registerInlineTestRunHandlers } from "./inlineTestRunMessageHandlers";
import { drainPanelInboundBuffer } from "./panelInboundBuffer";
import { createInboundMessageDispatcher } from "./inboundMessageDispatcher";
import { rememberUndoRedoRuntime } from "@hooks/useUndoRedoKeyHandler";
import {
  clearPanelReconnectWatchdog,
  clearFreshPageReadySent,
  schedulePanelReconnectWatchdog,
} from "./reconnectWatchdog";
import { reissueRunViewLoadAfterHostedReconnect } from "@hooks/useRunViewLoadWatchdog";
import { useAboutStore } from "@store/aboutStore";
import {
  useUpdateCheckStore,
  type UpdateCheckHostStatus,
} from "@store/updateCheckStore";
import { SERVER_UPDATE_STATUSES } from "@root/types/ServerUpdateTypes";
import { UPDATE_CHECK_ACTIONS } from "@root/types/UpdateCheckTypes";
import type { DashboardAboutInfo } from "@root/utils/CliAboutInfo";
import { resendPendingSnapshotContentRequests } from "@hooks/useWorkspaceSnapshotContent";
import { resendPendingAttachments } from "@utils/pendingAttachments";
import { resendPendingExternalFileAccessRequests } from "@utils/externalFileAccess";
import {
  getNotificationSeverityColor,
  handleCompletionNotificationEvent,
} from "@utils/browserNotifications";
import { announceAwaitingInput } from "@store/announcerStore";
import {
  NOTIFICATION_SEVERITY,
  DERIVED_NOTIFICATION_EVENTS,
  isHarnessId,
  NOTIFICATION_KINDS,
  USER_FEEDBACK_SEVERITY,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  UX_SNAPSHOT_STATUSES,
  type UserFeedbackSeverity,
  WORKFLOW_VIEW_ADDRESS_KIND,
  SERVER_RESTART_OUTCOMES,
} from "@root/types/DashboardConstants";
import { resolveServerRestartOutcome } from "@/components/settings/serverRestartPlan";
import type {
  CompletionNotificationEventPayload,
  UserFeedbackMessage,
  BatchedDashboardMessage,
  RunViewPagesLoadedMessage,
  ChildRunChangesMessage,
  ChildRunDeletedMessage,
  StepChildRunsMessage,
  FindInRunViewResultMessage,
} from "@root/types/WebviewMessageTypes";
import type { WorkflowOutputHistory } from "@root/types/OutputHistoryTypes";
import type { RunViewPageTableEntry } from "@root/utils/RunViewPagedHistory";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import {
  getExecutionRuntime,
  isPromptStep,
  isScriptStep,
} from "@root/types/CtrlYokeTypes";
import { deriveStepStatusesFromRuntime } from "@root/utils/StepStatusDerivation";
import { autoFocusOutputOnExecution } from "@utils/executionOutputFocus";
import { mergeSubWorkflowRuntime } from "@utils/subWorkflowRuntimeMerge";
import { getReadyPreferredViewAddress } from "@/navigation/readyRoute";
import {
  areWorkflowAddressesEqual,
  isEditableRunModeState,
  isTopRunModeFrameAddress,
} from "@utils/viewAddress";
import { isSameRunAddress } from "@root/utils/ChildRunIdentity";
import type { ChildRunAddress } from "@root/types/SubWorkflowTypes";
import { shownRunAddressOfView } from "@utils/inlineAddressNavigation";
import { childRunChangesKey } from "@utils/childRunChanges";
import { requestChildRunChanges } from "@utils/childRunChangesRequest";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import { routeForAddress, serializeRoute } from "@/navigation/route";
import { notifyUser, showWebviewToast } from "@utils/notifyUser";
import { notePanelMessage } from "@utils/memorySampler";
import { sendMessage, captureAndSendThemeVars } from "./sendMessage";

// ============================================================================
// Types
// ============================================================================

export type MessageHandler = (message: any) => void;
export type MessageHandlerMap = Record<string, MessageHandler>;

declare global {
  interface Window {
    /** Set by `standalone-shim.js`: keep reconnecting quietly for this long. */
    __cyExpectServerRestart?: (durationMs: number) => void;
  }
}

/** How long the browser keeps retrying a server that is rebuilding or restarting. */
const EXPECTED_SERVER_RESTART_MS = 120_000;
/**
 * A restart the browser can't reconnect to (a new address, a new token, or a
 * loopback bind) shows its own notice, so the shim's connection error banner
 * must not cover it for as long as the page stays open.
 */
const UNREACHABLE_SERVER_RESTART_MS = 24 * 60 * 60 * 1000;

function expectStandaloneServerRestart(durationMs: number): void {
  if (typeof window === "undefined") return;
  window.__cyExpectServerRestart?.(durationMs);
}

function openWorkflowAddressInNewTab(address: WorkflowViewAddress): void {
  if (typeof window === "undefined") return;
  const url = `${window.location.pathname}${serializeRoute(
    routeForAddress(address),
    window.location.search
  )}`;
  window.open(url, "_blank", "noopener,noreferrer");
}

function isCompletionNotificationEvent(
  value: unknown
): value is CompletionNotificationEventPayload {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const event = value as Record<string, unknown>;
  return (
    typeof event.id === "string" &&
    (event.kind === NOTIFICATION_KINDS.WORKFLOW ||
      event.kind === NOTIFICATION_KINDS.PROMPT ||
      event.kind === NOTIFICATION_KINDS.HOOK) &&
    typeof event.title === "string" &&
    typeof event.body === "string" &&
    typeof event.tag === "string" &&
    (event.severity === NOTIFICATION_SEVERITY.INFO ||
      event.severity === NOTIFICATION_SEVERITY.WARNING ||
      event.severity === NOTIFICATION_SEVERITY.ERROR)
  );
}

function isUserFeedbackMessage(value: unknown): value is UserFeedbackMessage {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const feedback = value as Record<string, unknown>;
  const validSeverity = Object.values(USER_FEEDBACK_SEVERITY).includes(
    feedback.severity as UserFeedbackSeverity
  );
  return (
    typeof feedback.id === "string" &&
    typeof feedback.message === "string" &&
    validSeverity &&
    (feedback.detail === undefined || typeof feedback.detail === "string") &&
    (feedback.dedupeKey === undefined || typeof feedback.dedupeKey === "string")
  );
}

/**
 * Messages that remain applicable while run navigation displays a historical
 * view: live PTY transport and host-pushed bookmark lists for that run.
 */
const RUN_VIEW_INDEPENDENT_MESSAGE_TYPES = new Set<string>([
  MESSAGE_TYPES.TERMINAL_STARTED,
  MESSAGE_TYPES.TERMINAL_OUTPUT,
  MESSAGE_TYPES.TERMINAL_ENDED,
  MESSAGE_TYPES.TERMINAL_CONTROLLER_CHANGED,
  MESSAGE_TYPES.TERMINAL_SIZE_CHANGED,
  MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS,
  MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED,
]);

// ============================================================================
// Send Message Helper
// ============================================================================

/**
 * Compile-time guard that the shared key list and this store's property shape
 * stay in step. A key in one and not the other is invisible at runtime: the
 * value round-trips to disk but is dropped on the way back, so the panel quietly
 * shows a global default for a property the workflow has actually saved.
 */
type AssertNoKeyDrift<T extends never> = T;
export type WorkflowPropertyKeysAreComplete = AssertNoKeyDrift<
  Exclude<keyof WorkflowProperties, WorkflowPayloadPropertyKey>
>;
export type WorkflowPropertyKeysAreReal = AssertNoKeyDrift<
  Exclude<WorkflowPayloadPropertyKey, keyof WorkflowProperties>
>;

function applyWorkflowPropertiesFromMessage(message: {
  workflowProperties?: Partial<WorkflowProperties>;
}): void {
  if (!Object.prototype.hasOwnProperty.call(message, "workflowProperties")) {
    return;
  }

  const normalized = normalizeWorkflowProperties(message.workflowProperties);
  useSettingsStore.getState().setWorkflowProperties(normalized);
  useWorkflowStore.getState().syncIncomingWorkflowProperties(normalized);
}

/** Whether a workflow-tagged push targets a workflow other than this view. */
function isForInactiveWorkflow(
  message: { workflowId?: string },
  requireWorkflowId = false
): boolean {
  const activeWorkflowId = useUiStore.getState().activeWorkflowId;
  return requireWorkflowId
    ? message.workflowId !== activeWorkflowId
    : Boolean(message.workflowId && message.workflowId !== activeWorkflowId);
}

/**
 * Return whether a requestless definition snapshot would move the client
 * backwards. Equal revisions must also retain a longer step list because an
 * append can reach the client before a snapshot that started reading disk.
 */
function isRegressiveDefinitionSnapshot(
  incomingDefinitionRevision: number | undefined,
  currentDefinitionRevision: number | null,
  incomingStepCount: number,
  currentStepCount: number
): boolean {
  return (
    incomingDefinitionRevision !== undefined &&
    currentDefinitionRevision !== null &&
    (incomingDefinitionRevision < currentDefinitionRevision ||
      (incomingDefinitionRevision === currentDefinitionRevision &&
        incomingStepCount < currentStepCount))
  );
}

/**
 * Adopt the definition revision a *targeted content push* carries — a message
 * that hands the client new steps directly instead of through a
 * `RUN_VIEW_LOADED` snapshot (STEPS_EXTENDED, REORDER_PROMPTS_CONFIRMED,
 * STEP_COLOR_UPDATED).
 *
 * Both heads move, and they mean different things. `displayedDefinitionRevision`
 * is what the next mutation is addressed with; `appliedDefinitionRevision` is
 * the revision whose content `workflowStore` genuinely holds, and moving it is
 * the load-bearing half. Every run-addressed write publishes a full
 * invalidation snapshot straight after this message, and RUN_VIEW_LOADED only
 * recognises that snapshot as a replay of what the client already has when the
 * *applied* head matches it (`isSameViewReplay`). Leave the applied head
 * behind and the client's own edit comes back looking like a view change, so
 * `loadWorkflow` clears runtime state — and with it the zundo undo history the
 * edit was just recorded into, which is exactly the "undo lights up for an
 * instant after a drag-reorder and then goes dark again" bug.
 */
function adoptPushedDefinitionRevision(definitionRevision: number): void {
  const displayedAddress = useUiStore.getState().displayedViewAddress;
  if (displayedAddress) {
    useExecutionPreviewStore
      .getState()
      .observeDefinitionRevision(displayedAddress, definitionRevision);
  }
  useUiStore.setState((state) => ({
    displayedDefinitionRevision:
      state.displayedDefinitionRevision === null
        ? definitionRevision
        : Math.max(state.displayedDefinitionRevision, definitionRevision),
  }));
  useUiStore.getState().markAppliedDefinitionRevision(definitionRevision);
}

// ============================================================================
// Shared Helpers
// ============================================================================

/**
 * Reset all cross-cutting state when the active workflow changes.
 * Called by FILE_SELECTED and SESSION_RESTORED after loadWorkflow().
 *
 * Clears history view, run counters, and enables the queue UI.
 * Preserves the user's in-progress ephemeral prompt:
 * - If editing an existing prompt (edit mode), cancels the edit and restores
 *   the saved new-prompt state so typed content is not lost.
 * - If already in new-prompt mode, leaves the editor content untouched.
 *
 * Pending edit caches for existing prompts are workflow-local. They are keyed
 * only by prompt target (`queue:index` / `finalStep`), so they must be cleared
 * when switching workflows to prevent drafts from one workflow appearing in
 * another workflow that has the same step index.
 */
function applyWorkflowChange(options?: {
  preserveViewAddress?: boolean;
  /**
   * Skip the historyOutputs clear when the caller immediately replaces it
   * (loadHistoryRun) or explicitly nulls it (hydrateLiveRunHistory). Clearing
   * first would destroy the previous reference and defeat the structural
   * sharing that keeps identical replayed history identity-stable.
   */
  skipHistoryOutputsClear?: boolean;
}): void {
  if (!options?.skipHistoryOutputsClear) {
    useWorkflowStore.getState().clearHistoryOutputs();
  }
  useUiStore.getState().clearHistoryView();
  if (!options?.preserveViewAddress) {
    // A replay of the shown run keeps its bookmarks: no list follows it.
    useWorkflowStore.getState().clearOutputBookmarks();
    // The previous workflow's address and revisions cannot address the new one.
    // Holding them would aim the next mutation at the workflow the user just left.
    // Every path that lands on an addressable workflow republishes them — the
    // RUN_VIEW_LOADED that follows a load, or the WORKFLOW_VIEW_IDENTITY that
    // follows the first write to a brand-new workflow.
    useUiStore.setState({
      displayedViewAddress: null,
      displayedRunDirectory: null,
      appliedViewAddress: null,
      appliedDefinitionRevision: null,
      displayedDefinitionRevision: null,
      displayedDescriptorRevision: null,
      // FILE_SELECTED/SESSION_RESTORED describe a normal live workflow and do
      // not carry addressed-lineage metadata. Do not let the system-generated
      // read-only state from the previously viewed run leak into a new workflow.
      viewedLineageIsSystemGenerated: false,
    });
  }
  useUiStore.getState().setFinalStepFooterExpanded(false);

  const editorStore = useEditorStore.getState();
  editorStore.clearMultiSelection();
  editorStore.clearAllPendingEdits();
  if (editorStore.selectionTarget.kind !== EDITOR_TARGET_KINDS.NEW_PROMPT) {
    // Was editing an existing prompt from the old workflow — cancel the edit so
    // the savedNewPromptState (what the user had typed before clicking edit) is
    // restored instead of being discarded.
    editorStore.cancelEdit();
  }
  // Already in new-prompt mode: leave the editor content as-is so the user
  // doesn't lose whatever they've typed.

  editorStore.setHasActiveQueue(true);

  // Do NOT clear workflowProperties here. The extension may include workflowProperties
  // on this same state message, or send WORKFLOW_PROPERTIES_UPDATE immediately after.
  // Clearing here causes a visible flash with global defaults before the real values
  // arrive. The property message path replaces the whole object, so unset fields still
  // fall through to global defaults without an intermediate blank render.
  useSettingsStore.getState().setWorkflowLoaded(true);
  useSettingsStore.getState().setWorkflowExternalRootsApprovalRequired(false);
}

function persistViewedWorkingFilePath(path: unknown): void {
  if (typeof path === "string" && path.trim().length > 0) {
    useUiStore.getState().setActiveWorkflowWorkingFilePath(path);
  } else if (path === null) {
    useUiStore.getState().setActiveWorkflowWorkingFilePath(null);
  }
}

function applyTerminalSettings(settings: TerminalSettings): void {
  terminalRegistry.updateTerminalOptions(settings);
}

/** INIT and GLOBAL_SETTINGS_UPDATED carry the host terminal's font family. */
function applyHostTerminalFontFamily(fontFamily: unknown): void {
  if (typeof fontFamily === "string") {
    terminalRegistry.setHostTerminalFontFamily(fontFamily);
  }
}

function applyTerminalSetting(path: string, value: unknown): void {
  if (!path.startsWith("terminal.")) return;

  const key = path.slice("terminal.".length) as keyof TerminalSettings;
  const nextSettings = {
    ...terminalRegistry.getTerminalSettings(),
    [key]: value,
  } as TerminalSettings;
  applyTerminalSettings(nextSettings);
}

function isDisplayingNonExecutingRun(
  view: Pick<
    ReturnType<typeof useUiStore.getState>,
    "displayedViewAddress" | "executionRunRef"
  >
): boolean {
  return (
    view.displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
    view.executionRunRef !== null &&
    view.executionRunRef !== view.displayedViewAddress.runRef
  );
}

/**
 * Single funnel for live execution-state transitions.
 *
 * A terminal state also ends the run this client tracks as executing. Nothing
 * else refreshes the addressed view at that moment, so the header would keep
 * reading the executing run's stale "running" summary and stay on Pause/Stop
 * instead of switching to Re-run the instant the workflow finishes.
 */
function applyExecutionState(state: ExecutionState, workflowId?: string): void {
  useWorkflowStore.getState().setExecutionState(state);
  if (isExecutionFinished(state)) {
    const targetWorkflowId =
      workflowId ?? useUiStore.getState().activeWorkflowId;
    if (targetWorkflowId) {
      useTerminalStore.getState().clearHeadlessControlTargets(targetWorkflowId);
    }
    useUiStore.getState().markExecutionRunFinished(state);
  } else if (state === EXECUTION_STATES.RUNNING) {
    // Mirrors the finished-state sync above: a continuation/append on the
    // run the client is already displaying gets no backend-pushed run-view
    // refresh at this transition (see markExecutionRunStarted), so this
    // client-side nudge is what keeps the banner/run-panel from reading the
    // pre-continuation state until the run ends.
    useUiStore.getState().markExecutionRunStarted();
  }
}

// ============================================================================
// Message Handlers
// ============================================================================

/**
 * Whether reloading could lose what is being typed into the focused element.
 * Not in an empty field, which a fresh page focuses by itself, or in a
 * terminal, which a server restart closes.
 */
function isTypingAtRisk(element: Element | null): boolean {
  if (!element || element.closest(".xterm")) return false;
  // A checkbox has a value too, but nothing is typed into it.
  if (element.matches('input:is([type="checkbox"], [type="radio"])')) {
    return false;
  }
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element.value !== "";
  }
  return element.matches('[contenteditable="true"]');
}

/**
 * Create all message handlers
 * Uses getState() pattern to access stores outside React render cycle
 */
export function createMessageHandlers(
  standalone: boolean = isStandalone
): MessageHandlerMap {
  const handlers: MessageHandlerMap = {};

  // --------------------------------------------------------------------------
  // INIT - Initial state from extension
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.INIT] = (message) => {
    const data = message.data || message;
    const workflowStore = useWorkflowStore.getState();
    const settingsStore = useSettingsStore.getState();
    const editorStore = useEditorStore.getState();
    const uiStore = useUiStore.getState();

    uiStore.setHostCapabilities(data.hostCapabilities ?? []);

    // Update model options from extension (dynamic from ModelRegistry)
    if (data.modelOptions) {
      settingsStore.setModelOptions(data.modelOptions);
    }

    // Update global settings
    if (data.globalSettings) {
      settingsStore.setGlobalSettings(data.globalSettings);
      if (data.globalSettings.terminal) {
        applyTerminalSettings(data.globalSettings.terminal);
      }
    }
    applyHostTerminalFontFamily(data.terminalFontFamily);
    if (data.licenseAccess) {
      settingsStore.setLicenseAccess(data.licenseAccess);
    }
    workflowStore.setCoordinationScope(data.coordinationScope ?? null);

    // Update workflow properties only if non-empty — sendInitialState() sends
    // workflowProperties: {} as a placeholder, which would wipe out properties
    // (resumeSession, endCondition, etc.) that were set by the user.
    if (
      data.workflowProperties &&
      Object.keys(data.workflowProperties).length > 0
    ) {
      const normalized = normalizeWorkflowProperties(data.workflowProperties);
      settingsStore.setWorkflowProperties(normalized);
      workflowStore.syncIncomingWorkflowProperties(normalized);
    }

    // Update harness status
    if (data.harnessStatus) {
      settingsStore.setAllHarnessStatuses(data.harnessStatus);
    }

    // Update available agents
    if (data.availableAgents) {
      settingsStore.setAvailableAgents(data.availableAgents);
    }

    // Update available skills
    if (data.availableSkills) {
      settingsStore.setAvailableSkills(data.availableSkills);
    }

    if (data.dev) {
      settingsStore.setDevStatus(data.dev);
    } else {
      settingsStore.setDevStatus(null);
    }

    // Load workflow if data includes prompts
    if (data.steps && data.steps.length > 0) {
      workflowStore.loadWorkflow({
        fileName: data.fileName || "",
        workflowName: data.workflowName,
        steps: data.steps,
        executionState: data.executionState as ExecutionState,
        stopReason: data.stopReason ?? undefined,
        pauseReason: data.pauseReason ?? undefined,
        currentStep: data.currentIndex || 0,
        activeStepIndices: data.activeStepIndices ?? [],
        results: data.results || [],
        finalStep: data.finalStep ?? null,
        finalStepStatus: data.finalStepStatus ?? null,
        finalStepLoopCount: data.finalStepLoopCount ?? 0,
        finalStepPhase: data.finalStepPhase ?? null,
      });
      editorStore.setHasActiveQueue(true);
      settingsStore.setWorkflowLoaded(true);
    }
  };

  handlers[MESSAGE_TYPES.COORDINATION_SCOPE_UPDATED] = (message) => {
    useWorkflowStore.getState().setCoordinationScope(message.scope);
  };

  // --------------------------------------------------------------------------
  // GLOBAL_SETTINGS_UPDATED - Config changed; update settings only, no workflow reset
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.GLOBAL_SETTINGS_UPDATED] = (message) => {
    const settingsStore = useSettingsStore.getState();
    if (message.withheldWorkspaceSettings) {
      settingsStore.setWithheldWorkspaceSettings(
        message.withheldWorkspaceSettings
      );
    }
    if (message.globalSettings) {
      settingsStore.setGlobalSettings(message.globalSettings);
      if (message.globalSettings.terminal) {
        applyTerminalSettings(message.globalSettings.terminal);
      }
    }
    applyHostTerminalFontFamily(message.terminalFontFamily);
    if (message.modelOptions) {
      settingsStore.setModelOptions(message.modelOptions);
    }
    if (message.licenseAccess) {
      settingsStore.setLicenseAccess(message.licenseAccess);
    }
  };

  handlers[MESSAGE_TYPES.OPEN_GLOBAL_SETTINGS_TAB] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setGlobalSettingsTab(message.tab);
    if (!uiStore.globalSettingsOpen) uiStore.toggleGlobalSettings();
  };

  // --------------------------------------------------------------------------
  // GLOBAL_SETTINGS_LOADED - Full global settings from configService
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.GLOBAL_SETTINGS_LOADED] = (message) => {
    const settingsStore = useSettingsStore.getState();
    settingsStore.setWithheldWorkspaceSettings(
      message.withheldWorkspaceSettings ?? []
    );
    settingsStore.setGlobalSettingsReadOnly(message.readOnly ?? false);
    if (message.settings) {
      settingsStore.setFullGlobalSettings(message.settings);
      if (message.settings.licenseAccess) {
        settingsStore.setLicenseAccess(message.settings.licenseAccess);
      }
      if (message.settings.settings?.terminal) {
        applyTerminalSettings(message.settings.settings.terminal);
      }
    }
    settingsStore.setLastCommitMessageGeneration(
      message.commitMessageGeneration ?? null
    );
    if (message.certMeta) {
      settingsStore.setLastCertGenerated(message.certMeta);
    } else if (!message.settings?.settings?.server?.tls?.enabled) {
      settingsStore.setLastCertGenerated(null);
    }
  };

  handlers[MESSAGE_TYPES.HARNESS_USAGE_UPDATED] = (message) => {
    if (Array.isArray(message.snapshots)) {
      useHarnessUsageStore.getState().setSnapshots(message.snapshots);
    }
  };

  handlers[MESSAGE_TYPES.WORKSPACE_STATS_UPDATED] = (message) => {
    useWorkspaceStatsStore.getState().setSnapshot(message.snapshot);
  };

  handlers[MESSAGE_TYPES.GLOBAL_SETTING_UPDATED] = (message) => {
    applyTerminalSetting(message.path, message.value);
  };

  handlers[MESSAGE_TYPES.WORKTREE_MANAGEMENT_STATE] = (message) => {
    const store = useSettingsStore.getState();
    store.setWorktreeManagement(message.state ?? null);
    if (message.requestId) {
      store.setWorktreeActionResult(message.requestId, {
        success: true,
        message: "Refreshed.",
      });
    }
  };

  handlers[MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT] = (message) => {
    if (message.error) {
      notifyUser(message.error, USER_FEEDBACK_SEVERITY.ERROR);
    }
    if (message.requestId) {
      useSettingsStore.getState().setWorktreeActionResult(message.requestId, {
        success: Boolean(message.success),
        message: message.message ?? "",
      });
    }
  };

  handlers[MESSAGE_TYPES.ABOUT_INFO_UPDATED] = ({ type: _type, ...info }) => {
    useAboutStore.getState().setInfo(info as DashboardAboutInfo);
  };

  handlers[MESSAGE_TYPES.UPDATE_CHECK_STATUS_UPDATED] = ({
    type: _type,
    ...status
  }) => {
    useUpdateCheckStore.getState().setStatus(status as UpdateCheckHostStatus);
  };

  handlers[MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED] = (message) => {
    const state = message.state;
    useUpdateCheckStore.getState().setServerUpdateState(state);
    // A restart refused after it was announced leaves the server running, so
    // no reconnect comes to clear the restart notice.
    if (
      state.status === SERVER_UPDATE_STATUSES.FAILED &&
      !state.serverStopped &&
      useSettingsStore.getState().serverRestart?.updatingToVersion
    ) {
      useSettingsStore.getState().setServerRestart(null);
    }
  };

  handlers[MESSAGE_TYPES.SERVER_UPDATE_DETAILS] = (message) => {
    useUpdateCheckStore.getState().setServerUpdateDetails(message.requestId, {
      ...message.preflight,
      canRestart: message.canRestart,
      runningWorkflows: message.runningWorkflows,
      openTerminals: message.openTerminals,
    });
  };

  handlers[MESSAGE_TYPES.UPDATE_CHECK_ACTION_FAILED] = (message) => {
    useUpdateCheckStore.getState().actionFailed(message.action, message.error);
    // The question closes on answer, so a failed save needs its own notice.
    if (message.action === UPDATE_CHECK_ACTIONS.CONSENT) {
      notifyUser(
        `Couldn't save your update check choice. ${message.error}`,
        USER_FEEDBACK_SEVERITY.ERROR
      );
    }
  };

  handlers[MESSAGE_TYPES.LICENSE_MACHINES_UPDATED] = (message) => {
    useSettingsStore.getState().setLicenseMachines(message.machines ?? []);
  };

  handlers[MESSAGE_TYPES.LICENSE_SEAT_USAGE_UPDATED] = (message) => {
    useSettingsStore.getState().setLicenseSeatUsage(message.usage);
  };

  handlers[MESSAGE_TYPES.LICENSE_ACTION_RESULT] = (message) => {
    useSettingsStore.getState().setLicenseActionResult({
      action: message.action,
      status: message.status,
      message: message.message,
    });
  };

  // Script creation replies are consumed by the ScriptConditionEditor instance
  // that issued the request. Register them here so the central dispatcher does
  // not report the addressed, component-local replies as unknown messages.
  handlers[MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATED] = () => undefined;
  handlers[MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATION_FAILED] = () =>
    undefined;
  handlers[MESSAGE_TYPES.HARNESS_DETECTION_RETRY_RESULT] = (message) => {
    if (typeof message.requestId !== "string") {
      return;
    }
    useUiStore.getState().setHarnessDetectionRetryResult({
      requestId: message.requestId,
      success: message.success === true,
      ...(Array.isArray(message.availableHarnesses)
        ? { availableHarnesses: message.availableHarnesses.filter(isHarnessId) }
        : {}),
      ...(typeof message.error === "string" ? { error: message.error } : {}),
    });
  };

  // --------------------------------------------------------------------------
  // Recently deleted (history trash)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.HISTORY_TRASHED] = (message) => {
    if (typeof message.entryId !== "string") return;
    const uiState = useUiStore.getState();
    const displayedWorkflowKey = uiState.displayedViewAddress?.workflowKey;
    const trashedDisplayed = Array.isArray(message.trashedLineages)
      ? message.trashedLineages.find(
          (lineage: { workflowKey?: unknown }) =>
            lineage.workflowKey === displayedWorkflowKey
        )
      : undefined;
    if (displayedWorkflowKey && trashedDisplayed) {
      uiState.setViewingDeletedWorkflow({
        workflowKey: displayedWorkflowKey,
        workflowName:
          typeof trashedDisplayed.workflowName === "string" &&
          trashedDisplayed.workflowName
            ? trashedDisplayed.workflowName
            : displayedWorkflowKey,
      });
    }
    const entryId = message.entryId;
    // Keep an on-screen Recently deleted summary current.
    if (useHistoryTrashStore.getState().listing) {
      getVsCodeApi().postMessage({
        type: MESSAGE_TYPES.HISTORY_TRASH_LIST_REQUEST,
      });
    }
    const skippedLive: unknown[] = Array.isArray(message.skippedLive)
      ? message.skippedLive
      : [];
    showWebviewToast(String(message.message), USER_FEEDBACK_SEVERITY.SUCCESS, {
      ...(skippedLive.length > 0
        ? {
            detail: `${skippedLive.length} running ${skippedLive.length === 1 ? "workflow was" : "workflows were"} kept.`,
          }
        : {}),
      action: {
        label: "Undo",
        onClick: () =>
          getVsCodeApi().postMessage({
            type: MESSAGE_TYPES.HISTORY_TRASH_RESTORE,
            entryId,
          }),
      },
    });
  };

  handlers[MESSAGE_TYPES.HISTORY_TRASH_LIST] = (message) => {
    if (!Array.isArray(message.entries)) return;
    useHistoryTrashStore.getState().setListing({
      entries: message.entries,
      retentionDays: Number(message.retentionDays),
      totalBytes: Number(message.totalBytes),
    });
  };

  handlers[MESSAGE_TYPES.HISTORY_TRASH_RESULT] = (message) => {
    const displayedWorkflowKey =
      useUiStore.getState().displayedViewAddress?.workflowKey;
    if (
      message.action === HISTORY_TRASH_ACTIONS.RESTORE &&
      message.ok === true &&
      displayedWorkflowKey &&
      Array.isArray(message.workflowKeys) &&
      message.workflowKeys.includes(displayedWorkflowKey)
    ) {
      useUiStore.getState().setViewingDeletedWorkflow(null);
    }
    if (typeof message.entryId === "string") {
      useHistoryTrashStore.getState().clearEntryPending(message.entryId);
    }
    showWebviewToast(
      String(message.message),
      message.ok === true
        ? USER_FEEDBACK_SEVERITY.SUCCESS
        : USER_FEEDBACK_SEVERITY.ERROR
    );
  };

  handlers[MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW] = (message) => {
    if (typeof message.requestId !== "string") return;
    useHistoryTrashStore.getState().receiveClearPreview({
      requestId: message.requestId,
      ...(message.preview ? { preview: message.preview } : {}),
      ...(typeof message.error === "string" ? { error: message.error } : {}),
    });
  };

  // --------------------------------------------------------------------------
  // Developer dashboard events
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.DEV_STATUS] = (message) => {
    useSettingsStore.getState().setDevStatus(message.dev ?? null);
  };

  handlers[MESSAGE_TYPES.DEV_BUILD_STARTED] = (message) => {
    useSettingsStore.getState().startDevBuild(message.script, message.command);
  };

  handlers[MESSAGE_TYPES.DEV_BUILD_OUTPUT] = (message) => {
    useSettingsStore
      .getState()
      .appendDevBuildOutput(message.stream, message.chunk ?? "");
  };

  handlers[MESSAGE_TYPES.DEV_BUILD_COMPLETED] = (message) => {
    useSettingsStore.getState().completeDevBuild({
      success: Boolean(message.success),
      exitCode: message.exitCode ?? null,
      signal: message.signal ?? null,
      durationMs: message.durationMs ?? 0,
      errorSummary: message.errorSummary,
    });
    notifyUser(
      message.success ? "Command completed" : "Command failed",
      message.success
        ? USER_FEEDBACK_SEVERITY.SUCCESS
        : USER_FEEDBACK_SEVERITY.ERROR
    );
  };

  handlers[MESSAGE_TYPES.DEV_RESTARTING] = (message) => {
    useUiStore.setState({
      devRestarting: true,
      startupReady: false,
      myClientId: "",
    });
    // A full window reload replaces this page along with the renderer, so a
    // handshake retry ~1.5 s in would only reach the host being torn down.
    // For extension host restart the webview IS retained and the watchdog is needed
    // as a self-healing fallback if the READY handshake doesn't complete.
    if (message.command !== "workbench.action.reloadWindow") {
      schedulePanelReconnectWatchdog();
    } else if (isStandalone) {
      // Tell the standalone shim to be patient with reconnects during the full
      // rebuild + window reload cycle, which can take 20-60+ seconds.
      // Without this the shim exhausts its 5 consecutive-failure limit (~5 s)
      // and shows a permanent error banner before the server comes back.
      expectStandaloneServerRestart(EXPECTED_SERVER_RESTART_MS);
    }
  };

  handlers[MESSAGE_TYPES.RECONNECT] = () => {
    // Extension host restarted but VS Code retained the old webview context.
    // Reset startup state and re-send READY so the new host can initialize.
    useTerminalStore.getState().clearHeadlessControlTargets();
    useUpdateCheckStore.getState().clearServerUpdateRequest();
    useWorkflowStore.getState().clearHeadlessApprovals();
    useUiStore.setState({
      devRestarting: false,
      startupReady: false,
      myClientId: "",
    });
    getVsCodeApi().postMessage({
      type: MESSAGE_TYPES.READY,
      preferredViewAddress: getReadyPreferredViewAddress(),
      pageLoadId: panelPageLoadId,
    });
    // schedulePanelReconnectWatchdog() is a no-op when this is a fresh
    // page load that already sent READY via BootstrapApp (freshPageReadySent=true).
    // It only arms the watchdog for retained contexts where the panel hasn't
    // yet received CLIENT_ID_ASSIGNED from the new extension host.
    schedulePanelReconnectWatchdog();
  };

  handlers[MESSAGE_TYPES.DEV_COMMAND_UNAVAILABLE] = (message) => {
    notifyUser(
      message.reason ?? "Developer command unavailable",
      USER_FEEDBACK_SEVERITY.ERROR
    );
  };

  handlers[MESSAGE_TYPES.UX_SNAPSHOT_SAVED] = (message) => {
    const ui = useUiStore.getState();
    if (message.error) {
      ui.setUxSnapshotStatus(UX_SNAPSHOT_STATUSES.ERROR);
      notifyUser(
        `UX snapshot failed: ${message.error}`,
        USER_FEEDBACK_SEVERITY.ERROR
      );
      return;
    }
    ui.setUxSnapshotStatus(UX_SNAPSHOT_STATUSES.SAVED);
    notifyUser(
      `UX snapshot saved to ${message.path}`,
      USER_FEEDBACK_SEVERITY.SUCCESS
    );
  };

  handlers[MESSAGE_TYPES.COMMIT_MESSAGE_GENERATION_UPDATED] = (message) => {
    useSettingsStore
      .getState()
      .setLastCommitMessageGeneration(message.record ?? null);
  };

  // --------------------------------------------------------------------------
  // FILE_SELECTED - New workflow file loaded
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.FILE_SELECTED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    useWorkflowStore.getState().loadWorkflow({
      fileName: message.fileName,
      workflowName: message.workflowName,
      steps: message.steps || [],
      parallelGroups: message.parallelGroups || [],
      finalStep: message.finalStep ?? null,
      finalStepStatus: message.finalStepStatus ?? null,
      finalStepLoopCount: message.finalStepLoopCount ?? 0,
      finalStepPhase: message.finalStepPhase ?? null,
      schemaWarnings: message.schemaWarnings ?? [],
    });
    persistViewedWorkingFilePath(message.workingFilePath);
    applyWorkflowChange();
    applyWorkflowPropertiesFromMessage(message);
  };

  // --------------------------------------------------------------------------
  // SESSION_RESTORED - Restore previous session with runtime state
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SESSION_RESTORED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const incomingDefinitionRevision =
      typeof message.definitionRevision === "number"
        ? message.definitionRevision
        : undefined;
    const currentUiState = useUiStore.getState();
    const currentDefinitionRevision = currentUiState.appliedDefinitionRevision;
    const currentStepCount = useWorkflowStore.getState().steps.length;
    const incomingStepCount = message.steps?.length ?? 0;
    // Replay of the *currently displayed* workflow, versus a load that replaces
    // it. WorkflowTaggedSink supplies workflowId for live updates; the direct,
    // untagged SESSION_RESTORED that replayWorkflowStateTo sends follows the
    // addressed RUN_VIEW_LOADED for the same workflow, so it must not clear
    // that view's identity and may be guarded against regressing it.
    //
    // The revision is what separates the two, and that makes this an
    // omission-based contract: a producer whose SESSION_RESTORED *replaces* the
    // displayed workflow must not send definitionRevision (see the comment in
    // PromptFileLoader's restore branch). This message carries no address, so
    // the guard below cannot tell two workflows' revisions apart — classifying
    // a replacement as a replay would compare unrelated revision numbers and
    // silently drop the incoming workflow.
    const isReplay =
      message.workflowId === undefined &&
      incomingDefinitionRevision !== undefined;
    if (
      isReplay &&
      isRegressiveDefinitionSnapshot(
        incomingDefinitionRevision,
        currentDefinitionRevision,
        incomingStepCount,
        currentStepCount
      )
    ) {
      WebviewLog.debug(
        `[SESSION_RESTORED] ignoring regressive snapshot: ` +
          `revision ${incomingDefinitionRevision}/${currentDefinitionRevision}, ` +
          `steps ${incomingStepCount}/${currentStepCount}`
      );
      return;
    }
    useWorkflowStore.getState().loadWorkflow({
      fileName: message.fileName,
      workflowName: message.workflowName,
      steps: message.steps || [],
      parallelGroups: message.parallelGroups || [],
      executionState: message.executionState as ExecutionState,
      stopReason: message.stopReason ?? undefined,
      pauseReason: message.pauseReason ?? undefined,
      currentStep: message.currentIndex || 0,
      activeStepIndices: message.activeStepIndices ?? [],
      results: message.results || [],
      finalStep: message.finalStep ?? null,
      finalStepStatus: message.finalStepStatus ?? null,
      finalStepLoopCount: message.finalStepLoopCount ?? 0,
      finalStepPhase: message.finalStepPhase ?? null,
      schemaWarnings: message.schemaWarnings ?? [],
    });
    persistViewedWorkingFilePath(message.workingFilePath);
    applyWorkflowChange({ preserveViewAddress: isReplay });
    if (isReplay && incomingDefinitionRevision !== undefined) {
      useUiStore
        .getState()
        .markAppliedDefinitionRevision(incomingDefinitionRevision);
    }
    applyWorkflowPropertiesFromMessage(message);
  };

  // --------------------------------------------------------------------------
  // SELECT_PROMPT_FOR_EDIT - The host asks to select a step once its view is
  // loaded (Edit in a new run on a file-backed step). It follows that view's
  // RUN_VIEW_LOADED in order, so the step list it indexes is already applied
  // when that load landed. It names the view the index belongs to and is dropped
  // unless that view is on screen: a load that was superseded or dropped would
  // otherwise select that index in whatever view is loaded instead.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT] = (message) => {
    const index = message.index;
    if (
      !areWorkflowAddressesEqual(
        message.viewAddress,
        useUiStore.getState().displayedViewAddress
      )
    ) {
      return;
    }
    const step =
      typeof index === "number" && Number.isInteger(index)
        ? useWorkflowStore.getState().steps[index]
        : undefined;
    if (!step) return;
    useEditorStore
      .getState()
      .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index }, step);
  };

  // --------------------------------------------------------------------------
  // STEPS_EXTENDED - Queue was extended with new steps
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STEPS_EXTENDED] = (message) => {
    // If workflowId is present (CLI watch mode), only apply to the active workflow.
    if (isForInactiveWorkflow(message)) {
      WebviewLog.debug("[STEPS_EXTENDED] ignoring push for inactive workflow");
      return;
    }

    // Queue growth is a definition mutation. Adopt its revision together with
    // the visible steps so edits made while the newly appended step is still
    // running do not submit the previous head and fail as stale. The value is
    // monotonic only within an address; run-view loads remain responsible for
    // resetting it when navigation/promotions move to another address.
    if (message.definitionRevision !== undefined) {
      adoptPushedDefinitionRevision(message.definitionRevision);
    }

    const workflowStore = useWorkflowStore.getState();

    // Update steps list (keep existing status for completed steps)
    const currentSteps = workflowStore.steps;
    const newSteps = (message.steps || []).map((step: any, index: number) => {
      // Preserve status from existing steps
      const existingStep = currentSteps[index] as any;
      return {
        ...step,
        status: existingStep?.status || STEP_STATUS.PENDING,
      };
    });
    const stepIdentityChanged =
      newSteps.length !== currentSteps.length ||
      newSteps.some(
        (step: WorkflowStep, index: number) =>
          index >= currentSteps.length ||
          !isStepContentEqual(step, currentSteps[index] as WorkflowStep)
      );
    if (stepIdentityChanged) {
      useEditorStore.getState().clearMultiSelection();
    }
    useEditorStore.getState().remapStepTargets(currentSteps, newSteps);

    WebviewLog.debug(
      `[STEPS_EXTENDED] ${currentSteps.length} ${newSteps.length} steps${message.workflowId ? ` (CLI workflowId=${message.workflowId.slice(0, 8)})` : ""}`
    );
    // Only record an undo entry when the user actually changed something.
    // Count changes cover add/remove. Content changes (same count, any
    // user-editable field different — see isStepContentEqual) cover edits.
    // Pure re-syncs (file-watcher firing after the extension writes the
    // working file) have identical content and must not pollute the undo stack.
    const stepCountChanged = newSteps.length !== currentSteps.length;
    const stepContentChanged =
      !stepCountChanged &&
      newSteps.some(
        (p: WorkflowStep, i: number) =>
          !isStepContentEqual(p, currentSteps[i] as WorkflowStep)
      );
    const nextParallelGroups =
      message.parallelGroups ?? workflowStore.parallelGroups;
    const parallelGroupsChanged =
      JSON.stringify(nextParallelGroups) !==
      JSON.stringify(workflowStore.parallelGroups);
    // Also suppress undo recording for the initial auto-load (0 → N steps).
    // Loading from an empty state is a system-driven restore, not a user edit.
    const isInitialAutoLoad = currentSteps.length === 0;
    const shouldRecord =
      !isInitialAutoLoad &&
      !message.runtimePromotionUndoSuppressed &&
      (stepCountChanged || stepContentChanged || parallelGroupsChanged);
    WebviewLog.debug(
      `[STEPS_EXTENDED] shouldRecord=${shouldRecord} (countChanged=${stepCountChanged} contentChanged=${stepContentChanged} isInitialAutoLoad=${isInitialAutoLoad} runtimePromotionUndoSuppressed=${message.runtimePromotionUndoSuppressed === true}) pastStatesBefore=${useWorkflowStore.temporal.getState().pastStates.length}`
    );
    // If executionState is piggybacked (sent alongside prompts to avoid a
    // separate render), apply it first — same synchronous call, same render.
    if (message.executionState !== undefined) {
      useWorkflowStore.temporal.getState().pause();
      workflowStore.setExecutionState(message.executionState as ExecutionState);
      useWorkflowStore.temporal.getState().resume();
    }
    if (!shouldRecord) {
      useWorkflowStore.temporal.getState().pause();
    }
    workflowStore.setPrompts(newSteps);
    workflowStore.setParallelGroups(nextParallelGroups);
    if (!shouldRecord) {
      useWorkflowStore.temporal.getState().resume();
    }
    // finalStep changes here are system-driven syncs, not user actions —
    // suppress their undo entries regardless of count change.
    if (message.finalStep !== undefined) {
      useWorkflowStore.temporal.getState().pause();
      workflowStore.setFinalStep(message.finalStep ?? null);
      useWorkflowStore.temporal.getState().resume();
    }
  };

  // --------------------------------------------------------------------------
  // STEP_COLOR_UPDATED - A run-addressed cosmetic step edit was persisted
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STEP_COLOR_UPDATED] = (message) => {
    if (isForInactiveWorkflow(message)) return;

    if (message.definitionRevision !== undefined) {
      adoptPushedDefinitionRevision(message.definitionRevision);
    }

    useWorkflowStore.getState().setStepsAndParallelGroups(
      useWorkflowStore
        .getState()
        .steps.map((step, index) =>
          message.indices.includes(index)
            ? { ...step, color: message.color ?? undefined }
            : step
        ),
      useWorkflowStore.getState().parallelGroups
    );
  };

  // --------------------------------------------------------------------------
  // REORDER_PROMPTS_CONFIRMED - Extension confirms pending prompts were reordered
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    // A reorder is a definition mutation whose new steps arrive here rather
    // than in a snapshot, so the applied head has to move with them — without
    // this the invalidation snapshot that follows the write is read as a view
    // change and `loadWorkflow` clears the undo entry `setPrompts` is about to
    // record. See `adoptPushedDefinitionRevision`.
    if (message.definitionRevision !== undefined) {
      adoptPushedDefinitionRevision(message.definitionRevision);
    }
    const workflowStore = useWorkflowStore.getState();
    useEditorStore.getState().clearMultiSelection();
    useEditorStore
      .getState()
      .remapStepTargets(workflowStore.steps, message.steps || []);
    // One `set`, so one undo entry covers the whole gesture — and so a drag
    // that only moved a step in or out of a parallel group (leaving the step
    // order untouched) still records one.
    workflowStore.setStepsAndParallelGroups(
      message.steps || [],
      message.parallelGroups ?? workflowStore.parallelGroups
    );
  };

  // --------------------------------------------------------------------------
  // PROMPT_DELETED - Prompt was deleted from queue
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.PROMPT_DELETED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    // The delete's new steps arrive here rather than in a snapshot, so the
    // applied head moves with them — see `adoptPushedDefinitionRevision`.
    // Without it the invalidation snapshot that follows the write is read as a
    // view change, and `loadWorkflow` drops live runtime state the persisted
    // history cannot restore (retry state, the live context-window readout,
    // in-flight streaming chunks) on top of redrawing the whole output pane.
    if (message.definitionRevision !== undefined) {
      adoptPushedDefinitionRevision(message.definitionRevision);
    }
    const workflowStore = useWorkflowStore.getState();
    useEditorStore.getState().clearMultiSelection();

    rememberUndoRedoRuntime(workflowStore.steps);
    useEditorStore
      .getState()
      .remapStepTargets(workflowStore.steps, message.steps || []);
    workflowStore.setFileName(message.fileName);
    workflowStore.setPrompts(message.steps || []);
    useWorkflowStore.temporal.getState().pause();
    workflowStore.setParallelGroups(
      message.parallelGroups ?? workflowStore.parallelGroups
    );
    useWorkflowStore.temporal.getState().resume();
    // Pause around setFinalStep — the delete action is already recorded by
    // setPrompts above; a second entry from setFinalStep would require two
    // undos to restore a single deleted prompt.
    if (message.finalStep !== undefined) {
      useWorkflowStore.temporal.getState().pause();
      workflowStore.setFinalStep(message.finalStep ?? null);
      useWorkflowStore.temporal.getState().resume();
    }
  };

  // --------------------------------------------------------------------------
  // EXECUTION_STARTED - Workflow execution has started
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.EXECUTION_STARTED] = (message) => {
    if (message.workflowId) {
      useWorkflowStore
        .getState()
        .clearHeadlessApprovalsForWorkflow(message.workflowId);
    }
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    const editorStore = useEditorStore.getState();
    const uiStore = useUiStore.getState();

    const isContinuation = message.isContinuation === true;
    const preserveStepCount = message.preserveStepCount ?? 0;

    // A continuation can only begin after the backend commits its pending
    // rewind, which removes the durable marker and its discard snapshot. Every
    // viewer receives EXECUTION_STARTED, whereas the follow-up run-view refresh
    // may not arrive until execution has returned, so clear this view-local
    // snapshot here as well. Without this, a second viewer keeps showing the
    // stale "Discard Continuation" banner while the run is already executing.
    if (isContinuation && uiStore.pendingRewind !== null) {
      useUiStore.setState({ pendingRewind: null });
    }

    WebviewLog.info(
      `[EXECUTION_STARTED] isContinuation=${isContinuation}, preserveStepCount=${preserveStepCount}, ` +
        `totalSteps=${message.totalSteps}, isViewingHistory=${uiStore.isViewingHistory}, ` +
        `historyOutputs=${workflowStore.historyOutputs ? "exists" : "null"}, ` +
        `liveEntries=${workflowStore.liveOrderedEntries.length}`
    );

    if (isContinuation && preserveStepCount > 0) {
      // Append-continuation run: promote history entries into liveOrderedEntries BEFORE
      // clearing history view, so the user still sees previous prompts' output.
      WebviewLog.info(
        `[EXECUTION_STARTED] Continuation — promoting ${preserveStepCount} history step(s) to live, then switching to live view`
      );
      workflowStore.promoteHistoryToLive(preserveStepCount);

      // Now safe to switch to live view (live data is populated)
      workflowStore.clearHistoryOutputs();
      uiStore.clearHistoryView();

      workflowStore.setFileName(message.fileName);
      workflowStore.setExecutionState(EXECUTION_STATES.RUNNING);
      workflowStore.setTotalSteps(message.totalSteps);
      workflowStore.setCurrentStep(preserveStepCount);
      workflowStore.setActiveStepIndices(message.activeStepIndices ?? []);

      // Reset only the new (not-yet-run) prompts to pending; preserve completed status.
      // Pause undo recording — execution start is not a user-undoable action.
      const updatedPrompts = workflowStore.steps.map((prompt, i) => {
        if (i < preserveStepCount) {
          return prompt; // Keep completed status and output
        }
        return { ...prompt, status: STEP_STATUS.PENDING as StepStatus };
      });
      useWorkflowStore.temporal.getState().pause();
      workflowStore.setPrompts(updatedPrompts);
      useWorkflowStore.temporal.getState().resume();

      // Clear runtime state only for the new steps (steps >= preserveStepCount)
      workflowStore.clearRuntimeStateFromStep(preserveStepCount);

      WebviewLog.debug(
        `[EXECUTION_STARTED] After promote — liveEntries=${useWorkflowStore.getState().liveOrderedEntries.length}`
      );
    } else {
      // Fresh start: switch to live view and reset everything
      WebviewLog.info(
        `[EXECUTION_STARTED] Fresh start — clearing all runtime state`
      );
      workflowStore.clearHistoryOutputs();
      uiStore.clearHistoryView();

      workflowStore.setFileName(message.fileName);
      workflowStore.setExecutionState(EXECUTION_STATES.RUNNING);
      workflowStore.setTotalSteps(message.totalSteps);
      workflowStore.setCurrentStep(0);
      workflowStore.setActiveStepIndices(message.activeStepIndices ?? []);

      const resetPrompts = workflowStore.steps.map((prompt) => ({
        ...prompt,
        status: STEP_STATUS.PENDING as StepStatus,
      }));
      // Pause undo recording — execution start is not a user-undoable action.
      useWorkflowStore.temporal.getState().pause();
      workflowStore.setPrompts(resetPrompts);
      useWorkflowStore.temporal.getState().resume();
      workflowStore.clearAllRuntimeState();
    }

    // Both branches above just set executionState to RUNNING directly
    // (not via applyExecutionState) — sync executionRunRef the same way that
    // path does, so a continuation on the run this client is already
    // displaying shows "Running" immediately instead of waiting on a
    // backend run-view refresh that (for an already-viewed run) never comes
    // until execution ends. See markExecutionRunStarted for why.
    useUiStore.getState().markExecutionRunStarted();

    // Mark editor as having active queue
    editorStore.setHasActiveQueue(true);

    // Handle ai-cli terminal sessions for the new run.
    const wfId = message.workflowId;
    if (wfId) {
      // Only the headless case can be decided from executionMode. It describes
      // where the step's *prompt* will eventually run, not that anything is
      // spawning now: pre-/end-conditions always run headlessly, so focusing the
      // terminal for an interactive step that opens with a pre-condition shows
      // an empty pane — permanently, when the gate's action is stopWorkflow or
      // skipPrompt and no PTY is ever created. Interactive focus therefore
      // belongs to whoever knows a terminal exists: TERMINAL_STARTED (see
      // terminalMessageHandlers, which covers script PTYs too) for a fresh
      // spawn, and the terminal-reuse branch below for a reused one.
      if (message.executionMode === EXECUTION_MODES.HEADLESS) {
        autoFocusOutputOnExecution(wfId, "output");
      }

      if (message.reusesRunningTerminal) {
        // Terminal reuse keeps the existing PTY — unfreeze and resume the existing
        // ai-cli session(s) instead of destroying and recreating them.
        const termStore = useTerminalStore.getState();
        const aiCliSessions = (termStore.sessions[wfId] ?? []).filter(
          (s) => s.kind === SESSION_KINDS.AI_CLI
        );
        for (const s of aiCliSessions) {
          terminalRegistry.unfreeze(wfId, s.id);
          termStore.resumeSession(wfId, s.id);
        }
        if (aiCliSessions.length > 0) {
          useUiStore.getState().setTerminalSessionActive(wfId, true);
          // No TERMINAL_STARTED follows a reused PTY, and this terminal is
          // already populated, so this is the one place at execution start that
          // can legitimately focus it.
          autoFocusOutputOnExecution(wfId, "terminal");
        }
      } else if (!isContinuation) {
        // Fresh non-reuse run start: clear old ai-cli sessions so the new PTY
        // gets a fresh xterm instance. Shell sessions survive run boundaries.
        //
        // Continuations intentionally keep the current ai-cli xterm until
        // TERMINAL_STARTED arrives. If the continuation is sent to the same
        // PTY, TERMINAL_STARTED updates the existing session in place. If it
        // spawns a new PTY, the terminal handler replaces the old ai-cli session
        // at that point. Clearing here creates a visible blank flash during
        // append-to-completed terminal-reuse runs because reusesRunningTerminal can be unknown
        // until the prompt-specific harness is selected.
        const aiCliSessionIds = (
          useTerminalStore.getState().sessions[wfId] ?? []
        )
          .filter((s) => s.kind === SESSION_KINDS.AI_CLI)
          .map((s) => s.id);
        terminalRegistry.clearAiCliSessions(wfId, aiCliSessionIds);
        useTerminalStore.getState().clearAiCliSessions(wfId);
      }
    }
  };

  // --------------------------------------------------------------------------
  // EXECUTION_STATE_CHANGED - Execution state changed (running/paused/stopped)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.EXECUTION_STATE_CHANGED] = (message) => {
    const executionState = message.state as ExecutionState;
    if (isExecutionFinished(executionState) && message.workflowId) {
      useWorkflowStore
        .getState()
        .clearHeadlessApprovalsForWorkflow(message.workflowId);
    }
    if (isForInactiveWorkflow(message)) {
      if (isExecutionFinished(executionState) && message.workflowId) {
        useTerminalStore
          .getState()
          .clearHeadlessControlTargets(message.workflowId);
      }
      return;
    }
    applyExecutionState(executionState, message.workflowId);
    useWorkflowStore.getState().setStopReason(message.stopReason ?? undefined);
    useWorkflowStore
      .getState()
      .setPauseReason(message.pauseReason ?? undefined);
    if (message.activeStepIndices !== undefined) {
      useWorkflowStore
        .getState()
        .setActiveStepIndices(message.activeStepIndices);
    }
  };

  handlers[MESSAGE_TYPES.ACTIVE_STEP_INDICES_CHANGED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    useWorkflowStore.getState().setActiveStepIndices(message.activeStepIndices);
  };

  handlers[MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED] = (message) => {
    useTerminalStore.getState().updateHeadlessControlTarget(message);
  };

  handlers[MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED] = (message) => {
    useWorkflowStore.getState().updateHeadlessApprovalRequest(message);
  };

  // --------------------------------------------------------------------------
  // PROGRESS_UPDATE - Current step/total steps updated
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.PROGRESS_UPDATE] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    workflowStore.setCurrentStep(message.current);
    workflowStore.setTotalSteps(message.total);
    if (message.activeStepIndices !== undefined) {
      workflowStore.setActiveStepIndices(message.activeStepIndices);
    }
  };

  // --------------------------------------------------------------------------
  // STEP_STATUS_CHANGED - Individual step status changed
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STEP_STATUS_CHANGED] = (message) => {
    const { stepIndex, status } = message;
    const resolvedStatus = status?.state || status;
    if (message.workflowId && isTerminalStepStatus(resolvedStatus)) {
      useWorkflowStore
        .getState()
        .clearHeadlessApprovalsForStep(message.workflowId, stepIndex);
    }
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    const { details } = message;
    if (message.activeStepIndices !== undefined) {
      workflowStore.setActiveStepIndices(message.activeStepIndices);
    }

    if (workflowStore.steps[stepIndex]) {
      // Pause around updatePrompt — step status changes are runtime events,
      // not user actions. Without this, every running/completed/failed status
      // transition during a workflow run would pollute the undo stack.
      useWorkflowStore.temporal.getState().pause();
      workflowStore.updatePrompt(stepIndex, {
        status: status.state || status,
        ...(details !== undefined
          ? {
              _runtime: {
                ...workflowStore.steps[stepIndex]._runtime,
                ...details,
              },
            }
          : {}),
      });
      useWorkflowStore.temporal.getState().resume();
    }

    // Do not clear live context on terminal status alone. Step handoff can
    // advance currentStep before the durable CLI token payload arrives, and
    // clearing here makes the just-finished row lose its context bar. Live
    // telemetry is cleared once CLI output persists token metadata.
    if (isTerminalStepStatus(resolvedStatus)) {
      return;
    }
  };

  // --------------------------------------------------------------------------
  // RETRY_ATTEMPT_CHANGED - Retry count updated for a step
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.RETRY_ATTEMPT_CHANGED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    workflowStore.setRetryState(
      message.stepIndex,
      message.currentRetry,
      message.maxRetries
    );
  };

  // --------------------------------------------------------------------------
  // EXECUTION_COMPLETED - Workflow execution finished
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.EXECUTION_COMPLETED] = (message) => {
    if (message.workflowId) {
      useWorkflowStore
        .getState()
        .clearHeadlessApprovalsForWorkflow(message.workflowId);
    }
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    const steps = workflowStore.steps;
    if (steps.length > 0) {
      const completedSteps = steps.map((step) => {
        const currentStatus = (step as { status?: StepStatus }).status;
        return isTerminalStepStatus(currentStatus)
          ? step
          : ({ ...step, status: STEP_STATUS.COMPLETED } as typeof step);
      });
      useWorkflowStore.temporal.getState().pause();
      workflowStore.setPrompts(completedSteps);
      useWorkflowStore.temporal.getState().resume();
    }
    applyExecutionState(EXECUTION_STATES.COMPLETED);
  };

  handlers[MESSAGE_TYPES.NOTIFICATION_EVENT] = (message) => {
    if (!isCompletionNotificationEvent(message?.event)) {
      return;
    }

    if (
      message.event.derivedEvent === DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT
    ) {
      announceAwaitingInput(message.event.body);
    }

    if (standalone) {
      useUiStore
        .getState()
        .showToast(
          message.event.body,
          getNotificationSeverityColor(message.event.severity),
          { dedupeKey: `notification:${message.event.id}` }
        );
    }

    void handleCompletionNotificationEvent(
      message.event,
      useSettingsStore.getState().fullGlobalSettings
    );
  };

  handlers[MESSAGE_TYPES.USER_FEEDBACK] = (message) => {
    if (!isUserFeedbackMessage(message)) {
      return;
    }

    useUiStore.getState().enqueueToast({
      id: message.id,
      message: message.message,
      severity: message.severity,
      detail: message.detail,
      dedupeKey: message.dedupeKey,
    });
  };

  // --------------------------------------------------------------------------
  // UPDATE_FINAL_PROMPT - Workflow-level finalStep updated
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.UPDATE_FINAL_PROMPT] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    // See `adoptPushedDefinitionRevision` — the final step is definition
    // content delivered without a snapshot, and the run-addressed write that
    // produced it publishes an invalidation right behind this message.
    if (message.definitionRevision !== undefined) {
      adoptPushedDefinitionRevision(message.definitionRevision);
    }
    useWorkflowStore.getState().setFinalStep(message.finalStep ?? null);
  };

  // --------------------------------------------------------------------------
  // FINAL_PROMPT_STATUS_CHANGED - Runtime status updates for finalStep phase
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED] = (message) => {
    if (message.workflowId && isTerminalStepStatus(message.status)) {
      useWorkflowStore
        .getState()
        .clearHeadlessApprovalsForStep(
          message.workflowId,
          -(message.loopCount + 1)
        );
    }
    if (isForInactiveWorkflow(message)) return;
    useWorkflowStore
      .getState()
      .setFinalStepStatus(
        (message.status as StepStatus | null) ?? null,
        message.loopCount ?? 0,
        message.phase ?? null
      );
    // A workflow finalStep announcing its running child run (a queue step's
    // arrives as STEP_STATUS_CHANGED details).
    if (message.details) {
      mergeSubWorkflowRuntime(
        {
          kind: FINAL_STEP_PHASES.FINAL_STEP,
          loopIndex: message.loopCount ?? 0,
        },
        { ...message.details, startedAt: Date.now() }
      );
    }
  };

  // --------------------------------------------------------------------------
  // FINAL_PROMPT_OUTPUT - CLI output for finalStep loop
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.FINAL_PROMPT_OUTPUT] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const store = useWorkflowStore.getState();
    const phase = getExecutionPhaseForScriptOutputSource(message.output.source);
    if (!message.output.isStreaming) {
      store.clearFinalStepStreamingChunk(
        message.loopIndex,
        phase,
        message.output.runIndex ?? 0,
        message.output.attemptIndex ?? 0
      );
    }
    const entry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: {
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: message.loopIndex,
      },
      runIndex: message.output.runIndex ?? 0,
      attemptIndex: message.output.attemptIndex ?? 0,
      phase,
      cliOutput: message.output,
      prompt: message.prompt,
      timestampMs: message.output.timestampMs ?? Date.now(),
      sequence: store.liveSequence,
      localSequence: true,
    };
    store.appendLiveEntry(entry);
  };

  // --------------------------------------------------------------------------
  // FINAL_PROMPT_STREAMING_CHUNK - Incremental streaming text chunk for finalStep
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.FINAL_PROMPT_STREAMING_CHUNK] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    useWorkflowStore
      .getState()
      .appendFinalStepStreamingChunk(
        message.loopIndex,
        message.chunk || "",
        message.phase,
        message.runIndex ?? 0,
        message.attemptIndex ?? 0,
        message.timestampMs,
        message.sequence
      );
  };

  // --------------------------------------------------------------------------
  // FINAL_PROMPT_STREAMING_EVENTS - Structured streaming events for finalStep
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.FINAL_PROMPT_STREAMING_EVENTS] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    useWorkflowStore
      .getState()
      .appendFinalStepStreamingEvents(
        message.loopIndex,
        message.events || [],
        message.attemptIndex ?? 0,
        message.runIndex ?? 0,
        message.phase,
        message.timestampMs,
        message.sequence
      );
  };

  // --------------------------------------------------------------------------
  // CLI_OUTPUT - Complete CLI output for a step
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CLI_OUTPUT] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const store = useWorkflowStore.getState();
    const phase = getExecutionPhaseForScriptOutputSource(message.output.source);
    if (!message.output.isStreaming) {
      store.clearStreamingChunk(
        message.stepIndex,
        phase,
        message.output.runIndex ?? 0,
        message.output.attemptIndex ?? 0
      );
    }
    const entry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: message.stepIndex },
      runIndex: message.output.runIndex ?? 0,
      attemptIndex: message.output.attemptIndex ?? 0,
      phase,
      cliOutput: message.output,
      prompt: message.prompt,
      timestampMs: message.output.timestampMs ?? Date.now(),
      sequence: store.liveSequence,
      localSequence: true,
    };
    store.appendLiveEntry(entry);

    if (
      isPromptStep(store.steps[message.stepIndex]) ||
      isScriptStep(store.steps[message.stepIndex])
    ) {
      const runtime = getExecutionRuntime(store.steps[message.stepIndex]);
      useWorkflowStore.temporal.getState().pause();
      store.updatePrompt(message.stepIndex, {
        _runtime: {
          ...runtime,
          sessionId:
            message.output.structured?.metadata?.sessionId ??
            runtime?.sessionId,
          elapsed: message.output.elapsed,
          contextWindowUsed:
            message.output.tokens?.contextWindowUsed ??
            runtime?.contextWindowUsed,
          contextWindowSize:
            message.output.tokens?.contextWindowSize ??
            runtime?.contextWindowSize,
        },
      });
      useWorkflowStore.temporal.getState().resume();
    }

    if (message.output.tokens?.contextWindowSize) {
      store.clearLiveContextWindow(message.stepIndex);
    }
  };

  handlers[MESSAGE_TYPES.SUB_WORKFLOW_SETTLED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const entry: OrderedSubWorkflowHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
      target: message.target,
      timestampMs: message.timestampMs,
      sequence: message.sequence,
      subWorkflowOutput: message.output,
    };
    const store = useWorkflowStore.getState();
    store.appendLiveEntry(entry);

    // The card offers the child run instead of Edit once it knows the child.
    const { output } = message;
    mergeSubWorkflowRuntime(message.target, {
      child: output.child,
      startedAt: message.timestampMs,
      completedAt: message.timestampMs,
    });
  };

  // Refreshed child attempt rows. The host throttles them per client, so one can
  // land after the client moved on; only the run still on screen takes them.
  handlers[MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED] = (message) => {
    const ui = useUiStore.getState();
    const shown = shownRunAddressOfView(ui.appliedViewAddress, ui.inlineFrames);
    if (!shown || !isSameRunAddress(shown, message.run)) return;
    useUiStore.setState({ childRunRows: message.rows });
  };

  // The shown run (top-level or inline child) settled, paused, or its warnings
  // changed: update its summary and/or warnings in place without reloading the
  // view. A push that arrives after the client moved on is dropped.
  handlers[MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED] = (message) => {
    const ui = useUiStore.getState();
    // Use the applied address: during a load the displayed address is already
    // optimistic, while the workflow stores still belong to the applied run.
    const shown = shownRunAddressOfView(ui.appliedViewAddress, ui.inlineFrames);
    if (
      !shown ||
      !message.run ||
      (!message.summary && message.runWarnings === undefined) ||
      !isSameRunAddress(shown, message.run)
    )
      return;
    ui.applyShownRunSummaryUpdate({
      run: message.run,
      isChildRun: Boolean(message.run.child?.length),
      summary: message.summary,
      runWarnings: message.runWarnings,
    });
  };

  // --------------------------------------------------------------------------
  // CLI_STREAMING_CHUNK - Incremental streaming text chunk
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CLI_STREAMING_CHUNK] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    workflowStore.appendStreamingChunk(
      message.stepIndex,
      message.chunk || "",
      message.phase,
      message.runIndex ?? 0,
      message.attemptIndex ?? 0,
      message.timestampMs,
      message.sequence
    );
  };

  // --------------------------------------------------------------------------
  // CLI_STREAMING_EVENTS - Structured events for Claude/Codex CLI
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CLI_STREAMING_EVENTS] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    const events = message.events || [];

    // Append events to streaming buffer (creates buffer if needed)
    // Events are accumulated and displayed in real-time as formatted structured output
    workflowStore.appendStreamingEvents(
      message.stepIndex,
      events,
      message.attemptIndex ?? 0,
      message.runIndex ?? 0,
      message.phase,
      message.timestampMs,
      message.sequence
    );
  };

  // --------------------------------------------------------------------------
  // CONTEXT_WINDOW_UPDATE - Live context window usage update for a running step
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const workflowStore = useWorkflowStore.getState();
    const step = workflowStore.steps[message.stepIndex];
    const stepStatus = step ? (step as { status?: StepStatus }).status : null;

    // Context updates are live telemetry for the currently executing step.
    // A late update from a just-finished prompt must not overwrite the completed
    // CLI output token metadata, which is the durable source used by history.
    if (
      !isWorkflowRunning(workflowStore.executionState) ||
      isTerminalStepStatus(stepStatus)
    ) {
      return;
    }

    workflowStore.updateLiveContextWindow(
      message.stepIndex,
      message.used,
      message.size
    );
  };

  handlers[MESSAGE_TYPES.FINAL_STEP_CONTEXT_WINDOW_UPDATE] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const store = useWorkflowStore.getState();
    if (
      !isWorkflowRunning(store.executionState) ||
      store.finalStepLoopCount !== message.loopIndex ||
      store.finalStepPhase !== FINAL_STEP_PHASES.FINAL_STEP ||
      isTerminalStepStatus(store.finalStepStatus)
    ) {
      return;
    }

    store.updateLiveFinalStepContextWindow(
      message.loopIndex,
      message.used,
      message.size
    );
  };

  // --------------------------------------------------------------------------
  // CLI_WATCH_OUTPUT - Live CLI output streamed from a CLI-managed workflow.
  // Only processed when this workflowId is the currently active workflow so
  // outputs from background CLI sessions are not mixed into the live view.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CLI_WATCH_OUTPUT] = (message) => {
    if (isForInactiveWorkflow(message, true)) return;
    const store = useWorkflowStore.getState();
    const entry: OrderedCliHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: message.stepIndex },
      runIndex: message.output.runIndex ?? 0,
      attemptIndex: message.output.attemptIndex ?? 0,
      // The watcher forwards *every* CLI entry for the step, condition and
      // worktree-setup scripts included, so the phase must be recovered the
      // same way CLI_OUTPUT does. Leaving it undefined filed them all under the
      // prompt phase, where `appendLiveEntry`'s identity match let a script's
      // output overwrite the step's AI response.
      phase: getExecutionPhaseForScriptOutputSource(message.output.source),
      cliOutput: message.output,
      prompt: message.prompt,
      timestampMs: message.output.timestampMs ?? Date.now(),
      sequence: store.liveSequence,
      localSequence: true,
    };
    store.appendLiveEntry(entry);

    if (
      isPromptStep(store.steps[message.stepIndex]) ||
      isScriptStep(store.steps[message.stepIndex])
    ) {
      const runtime = getExecutionRuntime(store.steps[message.stepIndex]);
      useWorkflowStore.temporal.getState().pause();
      store.updatePrompt(message.stepIndex, {
        _runtime: {
          ...runtime,
          sessionId:
            message.output.structured?.metadata?.sessionId ??
            runtime?.sessionId,
          elapsed: message.output.elapsed,
          contextWindowUsed:
            message.output.tokens?.contextWindowUsed ??
            runtime?.contextWindowUsed,
          contextWindowSize:
            message.output.tokens?.contextWindowSize ??
            runtime?.contextWindowSize,
        },
      });
      useWorkflowStore.temporal.getState().resume();
    }

    if (message.output.tokens?.contextWindowSize) {
      store.clearLiveContextWindow(message.stepIndex);
    }
  };

  // --------------------------------------------------------------------------
  // STATUS_MESSAGE - Status message for a step (info/warning/error)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STATUS_MESSAGE] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const store = useWorkflowStore.getState();
    const stepIndex = Number(message.stepIndex);
    const target: OutputExecutionTarget =
      Number.isFinite(stepIndex) && stepIndex < 0
        ? {
            kind: FINAL_STEP_PHASES.FINAL_STEP,
            loopIndex: Math.abs(stepIndex) - 1,
          }
        : {
            kind: FINAL_STEP_PHASES.QUEUE,
            stepIndex: Math.max(0, stepIndex),
          };
    // Prefer the extension-clock origination timestamp over a webview-side
    // Date.now(): the two clocks aren't the same domain (worse yet over a
    // hosted-browser WebSocket), and rows are sorted by timestamp, so
    // stamping on receipt raced this status row against the CLI/script row
    // it's meant to precede or follow.
    const resolvedTimestampMs = message.timestampMs ?? Date.now();
    const entry: OrderedStatusHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target,
      statusMessage: {
        message: message.message,
        severity: message.severity ?? "info",
        timestamp: resolvedTimestampMs,
      },
      ...pickOutputAttempt(message),
      timestampMs: resolvedTimestampMs,
      sequence: store.liveSequence,
      localSequence: true,
    };
    store.appendLiveEntry(entry);
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_NAME_UPDATED - Workflow name changed
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_NAME_UPDATED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    // The name is zundo-covered definition content (`describeChange` renders
    // "Renamed to X"), delivered without a snapshot — see
    // `adoptPushedDefinitionRevision`.
    if (message.definitionRevision !== undefined) {
      adoptPushedDefinitionRevision(message.definitionRevision);
    }
    const workflowStore = useWorkflowStore.getState();
    workflowStore.setWorkflowName(message.workflowName);
  };

  // --------------------------------------------------------------------------
  // RECENT_WORKFLOWS - List of recent workflow files
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.RECENT_WORKFLOWS] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setRecentWorkflows(message.workflows || [], message.seq);
    if (message.hostTimeZone) uiStore.setHostTimeZone(message.hostTimeZone);
  };

  // RECENT_WORKFLOW_UPDATED - one lineage's row, pushed when it changes
  handlers[MESSAGE_TYPES.RECENT_WORKFLOW_UPDATED] = (message) => {
    useUiStore.getState().upsertRecentWorkflow(message.workflow, message.seq);
  };

  // WORKFLOW_VARIANT_CREATED - create and navigate only the requesting client
  handlers[MESSAGE_TYPES.WORKFLOW_VARIANT_CREATED] = (message) => {
    const uiStore = useUiStore.getState();
    const pending = uiStore.duplicateWorkflowRequest;
    const dialog = uiStore.duplicateWorkflowDialogData;
    if (!pending || !dialog || pending.requestId !== message.requestId) {
      return;
    }

    const vscode = getVsCodeApi();
    uiStore.closeDuplicateWorkflowDialog();
    vscode.postMessage({ type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS });
    navigateToWorkflowAddress(vscode, message.address, pending.workflowName);
    const toastMessage = `Created workflow "${pending.workflowName}"`;
    if (!standalone) {
      notifyUser(toastMessage, USER_FEEDBACK_SEVERITY.SUCCESS);
      return;
    }
    // Standalone-only: an action's onClick closure cannot cross the postMessage
    // boundary to the extension host, so the panel took the notifyUser() path above.
    showWebviewToast(toastMessage, USER_FEEDBACK_SEVERITY.SUCCESS, {
      action: {
        label: "Open in New Tab",
        onClick: () => openWorkflowAddressInNewTab(message.address),
      },
    });
  };

  // WORKFLOW_VARIANT_FAILED - keep the dialog and its typed name open
  handlers[MESSAGE_TYPES.WORKFLOW_VARIANT_FAILED] = (message) => {
    const uiStore = useUiStore.getState();
    if (uiStore.duplicateWorkflowRequest?.requestId !== message.requestId) {
      return;
    }
    uiStore.retireDuplicateWorkflowRequest(message.error);
  };

  // --------------------------------------------------------------------------
  // OPEN_NEW_WORKFLOW_MODAL - Open modal to create new workflow
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.OPEN_NEW_WORKFLOW_MODAL] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.openNewWorkflowModal({
      templates: message.templates || [],
      defaultTemplateId: message.defaultTemplateId,
      defaultTemplateSource: message.defaultTemplateSource,
      openCreateTemplateForm: message.openCreateTemplateForm,
    });
  };

  handlers[MESSAGE_TYPES.TEMPLATE_CATALOG_LOADED] = (message) => {
    useUiStore.getState().setTemplateCatalog(message.templates ?? []);
  };

  // --------------------------------------------------------------------------
  // TEMPLATE_INFO - Template details for preview
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.TEMPLATE_INFO] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setCurrentTemplate(message.template);
  };

  // --------------------------------------------------------------------------
  // DEFAULT_TEMPLATE_SET - Confirm default template was set
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.DEFAULT_TEMPLATE_SET] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setDefaultTemplateId(message.defaultTemplateId);
    uiStore.setDefaultTemplateConfirmedId(message.defaultTemplateId);
    uiStore.setDefaultTemplateSource(message.defaultTemplateSource);
    uiStore.setLastSavedTemplateScope(message.scope);
  };

  handlers[MESSAGE_TYPES.TEMPLATE_VARIABLE_DEFAULTS_SET] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setTemplates(message.templates);
    uiStore.setTemplateCatalog(message.templates);
    const refreshedTemplate = message.templates.find(
      (template: TemplateInfo) => template.id === message.templateId
    );
    if (refreshedTemplate?.id === uiStore.currentTemplate?.id) {
      uiStore.setCurrentTemplate(refreshedTemplate);
    }
    uiStore.setTemplateVariableDefaultsSaved({
      templateId: message.templateId,
      variableNames: message.variableNames,
      scope: message.scope,
    });
    uiStore.setLastSavedTemplateScope(message.scope);
  };

  // --------------------------------------------------------------------------
  // CUSTOM_TEMPLATE_CREATED - Result of creating a template from the webview form
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CUSTOM_TEMPLATE_CREATED] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setCustomTemplateCreated({
      templates: message.templates || [],
      templateId: message.templateId,
      error: message.error,
    });
  };

  // --------------------------------------------------------------------------
  // TEMPLATE_FILE_SELECTED - OS file picker result for a template variable
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.TEMPLATE_FILE_SELECTED] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setTemplateFileSelection({
      variable: message.variable,
      path: message.path,
    });
  };

  // --------------------------------------------------------------------------
  // SAVE_LOCATION_SELECTED - OS folder picker result for Save As location
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SAVE_LOCATION_SELECTED] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setSaveLocationSelection({ path: message.path });
  };

  // --------------------------------------------------------------------------
  // SUB_WORKFLOW_STEP_FILE_SELECTED - the step editor's Workflow-mode pick
  // (native picker or hosted modal), as the reference the step stores.
  // Dropped unless the editor is still on the target the pick was asked for
  // (the echoed `targetKey`) and that target is still a file-reference
  // workflow step, so a slow pick cannot land on another step.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED] = (message) => {
    if (typeof message.path !== "string") return;
    // The Add step menu's favorite workflows ask for the same reference.
    if (resolveFavoriteWorkflowReference(message.targetKey, message.path))
      return;
    const editor = useEditorStore.getState();
    if (
      message.targetKey !==
        editorTargetKey(
          editor.selectionTarget,
          useWorkflowStore.getState().steps,
          useUiStore.getState().appliedViewAddress
        ) ||
      !isSubWorkflowEditorStepType(editor.stepType) ||
      editor.subWorkflowInline !== null
    ) {
      return;
    }
    editor.setSubWorkflowPath(message.path);
  };

  handlers[MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_VALIDATED] = (message) => {
    if (
      typeof message.requestId !== "string" ||
      typeof message.filePath !== "string"
    )
      return;
    useEditorStore
      .getState()
      .applySubWorkflowPathValidation(
        message.requestId,
        message.filePath,
        typeof message.error === "string" ? message.error : undefined
      );
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_CREATED - New workflow file was created
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_CREATED] = (message) => {
    const uiStore = useUiStore.getState();
    uiStore.setCreateWorkflowPending(false);
    // Only close the modal on success; errors are shown by the extension via showErrorMessage
    if (!message.error) {
      uiStore.closeNewWorkflowModal();
    }
  };

  // --------------------------------------------------------------------------
  // CLOSE_MODAL - Close any open modal
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CLOSE_MODAL] = () => {
    const uiStore = useUiStore.getState();
    uiStore.closeNewWorkflowModal();
  };

  // --------------------------------------------------------------------------
  // MODEL_OPTIONS_UPDATE - Refresh model lists after registry loads
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.MODEL_OPTIONS_UPDATE] = (message) => {
    const settingsStore = useSettingsStore.getState();
    const data = message.data || message;
    if (data.modelOptions) {
      settingsStore.setModelOptions(data.modelOptions);
    }
  };

  // --------------------------------------------------------------------------
  // HARNESS_STATUS_UPDATE - Update harness availability
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.HARNESS_STATUS_UPDATE] = (message) => {
    const settingsStore = useSettingsStore.getState();
    const data = message.data || message;
    if (data.harnessStatus) {
      settingsStore.setAllHarnessStatuses(data.harnessStatus);
    }
  };

  handlers[MESSAGE_TYPES.HARNESS_CAPABILITY_SNAPSHOT] = (message) => {
    const snapshot = message.data?.snapshot;
    if (snapshot) {
      useHarnessCapabilityStore.getState().setCapabilitySnapshot(snapshot);
    }
  };

  // --------------------------------------------------------------------------
  // AGENTS_UPDATE - Update available agents list
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.AGENTS_UPDATE] = (message) => {
    const settingsStore = useSettingsStore.getState();
    const data = message.data || message;
    if (data.availableAgents) {
      settingsStore.setAvailableAgents(data.availableAgents);
    }
  };

  // --------------------------------------------------------------------------
  // SKILLS_UPDATE - Update available skills list
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SKILLS_UPDATE] = (message) => {
    const settingsStore = useSettingsStore.getState();
    const data = message.data || message;
    if (data.availableSkills) {
      settingsStore.setAvailableSkills(data.availableSkills);
    }
  };

  // --------------------------------------------------------------------------
  // MCP_REGISTRY_SERVERS_UPDATE - Managed MCP registry list for the manager UI
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.MCP_REGISTRY_SERVERS_UPDATE] = (message) => {
    useMcpManagerStore
      .getState()
      .setManagedServers(message.servers ?? [], message.errors);
  };

  // --------------------------------------------------------------------------
  // SECRET_REGISTRY_UPDATE - Safe secret names and metadata only
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SECRET_REGISTRY_UPDATE] = (message) => {
    useSecretRegistryStore
      .getState()
      .setEntries(message.scope, message.secrets ?? []);
  };

  // Write confirmations intentionally carry no value and are not merged into
  // the registry until the next explicit list request.
  handlers[MESSAGE_TYPES.SECRET_SET] = (message) => {
    useSecretRegistryStore.getState().setLastAction(message);
  };

  handlers[MESSAGE_TYPES.SECRET_DELETED] = (message) => {
    useSecretRegistryStore.getState().setLastAction(message);
  };

  // --------------------------------------------------------------------------
  // SHOW_BATCH_APPROVAL_REQUEST - UserInteractionPort batch-approval prompt
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SHOW_BATCH_APPROVAL_REQUEST] = (message) => {
    if (message.request) {
      useBatchApprovalStore.getState().setPendingRequest(message.request);
    }
  };

  // SHOW_CHOICE_REQUEST - UserInteractionPort single-choice prompt
  handlers[MESSAGE_TYPES.SHOW_CHOICE_REQUEST] = (message) => {
    if (message.request) {
      useChoiceStore.getState().setPendingRequest(message.request);
    }
  };

  handlers[MESSAGE_TYPES.WORKFLOW_EXTERNAL_ROOTS_APPROVAL_REQUIRED] = (
    message
  ) => {
    const activeWorkflowId = useUiStore.getState().activeWorkflowId;
    if (message.workflowId === activeWorkflowId) {
      useSettingsStore
        .getState()
        .setWorkflowExternalRootsApprovalRequired(
          message.pendingRoots.length > 0
        );
    }
  };

  // --------------------------------------------------------------------------
  // MCP_LOCAL_SCAN_RESULT - Local MCP scan results for the manager UI
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.MCP_LOCAL_SCAN_RESULT] = (message) => {
    useMcpManagerStore
      .getState()
      .setLocalScanResult(
        message.servers ?? [],
        message.error,
        message.userConfigPaths
      );
  };

  handlers[MESSAGE_TYPES.LSP_SERVERS_UPDATE] = (message) => {
    useLanguageServerStore.getState().setServers({
      hostPlatform: message.hostPlatform,
      definitions: message.definitions ?? [],
      catalog: message.catalog ?? [],
      probes: message.probes ?? [],
      statuses: message.statuses ?? [],
      detectedLanguages: message.detectedLanguages ?? [],
      approvedWorkspaceDefinitionIds:
        message.approvedWorkspaceDefinitionIds ?? [],
    });
  };
  handlers[MESSAGE_TYPES.LSP_LOCAL_SCAN_RESULT] = (message) => {
    useLanguageServerStore
      .getState()
      .setLocalScan(
        message.servers ?? [],
        message.error,
        message.userConfigPaths
      );
  };
  handlers[MESSAGE_TYPES.LSP_INSTALL_PROGRESS] = (message) => {
    useLanguageServerStore
      .getState()
      .setInstallProgress(
        message.id,
        message.output,
        message.error,
        message.complete,
        message.copyableCommand
      );
  };
  handlers[MESSAGE_TYPES.LSP_EXPORT_RESULT] = (message) => {
    useLanguageServerStore.getState().setExportResult(message);
  };

  // --------------------------------------------------------------------------
  // MCP_REGISTRY_SEARCH_RESULT - Registry search results for the manager UI
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.MCP_REGISTRY_SEARCH_RESULT] = (message) => {
    useMcpManagerStore
      .getState()
      .setRemoteSearchResult(
        message.requestId,
        message.servers ?? [],
        message.error,
        message.nextCursor
      );
  };

  // --------------------------------------------------------------------------
  // Community templates - Settings → Templates, Community templates column
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.COMMUNITY_TEMPLATE_INDEX_RESULT] = (message) => {
    useCommunityTemplatesStore
      .getState()
      .setIndexResult(message.templates ?? [], message.error);
  };
  handlers[MESSAGE_TYPES.COMMUNITY_TEMPLATE_INSTALL_RESULT] = (message) => {
    useCommunityTemplatesStore.getState().setInstallResult(message);
  };
  handlers[MESSAGE_TYPES.COMMUNITY_TEMPLATE_UNINSTALL_RESULT] = (message) => {
    useCommunityTemplatesStore.getState().setUninstallResult(message);
  };

  // --------------------------------------------------------------------------
  // Skills registry (skills.sh) - search, audits, GitHub location, install
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SKILLS_REGISTRY_SEARCH_RESULT] = (message) => {
    useSkillsRegistryStore
      .getState()
      .setSearchResult(
        message.requestId,
        message.skills ?? [],
        message.error,
        message.topSnapshotDate
      );
  };
  handlers[MESSAGE_TYPES.SKILLS_REGISTRY_AUDITS_RESULT] = (message) => {
    useSkillsRegistryStore.getState().setAuditResults(message.results ?? []);
  };
  handlers[MESSAGE_TYPES.REGISTRY_SKILL_LOCATION_RESULT] = (message) => {
    useSkillsRegistryStore
      .getState()
      .setLocationResult(
        message.source,
        message.slug,
        message.location,
        message.error
      );
  };
  handlers[MESSAGE_TYPES.REGISTRY_SKILL_INSTALL_RESULT] = (message) => {
    useSkillsRegistryStore
      .getState()
      .setInstallResult(
        message.source,
        message.slug,
        message.success ? undefined : (message.error ?? "Install failed")
      );
    if (message.success) {
      useHarnessFileStore.getState().requestFiles();
    }
  };
  handlers[MESSAGE_TYPES.SKILLS_REGISTRY_UPDATE_CHECK_RESULT] = (message) => {
    useSkillsRegistryStore
      .getState()
      .setUpdateCheckResults(message.results ?? []);
  };

  // --------------------------------------------------------------------------
  // HARNESS_FILES_RESULT - File enumeration results
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.HARNESS_FILES_RESULT] = (message) => {
    useHarnessFileStore
      .getState()
      .setFiles(message.files ?? [], message.targetDirectories ?? []);
  };

  // --------------------------------------------------------------------------
  // HARNESS_FILE_OP_RESULT - Result of an export/import/delete/sync operation
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.HARNESS_FILE_OP_RESULT] = (message) => {
    const store = useHarnessFileStore.getState();
    if (message.success) {
      if (message.files) {
        store.setFiles(message.files, message.targetDirectories);
      } else {
        store.setLoading(false);
      }
      store.setError(null);
    } else {
      store.setError(message.error ?? "Operation failed");
    }
  };

  // --------------------------------------------------------------------------
  // OPEN_HARNESS_DIR_RESULT - Result of an open-folder request
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.OPEN_HARNESS_DIR_RESULT] = (message) => {
    if (!message.success) {
      notifyUser(
        message.error ?? "Unable to open folder",
        USER_FEEDBACK_SEVERITY.WARNING
      );
    } else if (message.path) {
      useWorkspaceViewerStore.getState().openToDirectory(message.path);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_PROPERTIES_UPDATE - Update workflow-level properties
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE] = (message) => {
    const settingsStore = useSettingsStore.getState();
    const workflowStore = useWorkflowStore.getState();

    // Handle both message.data and direct message structure (like vanilla implementation)
    const data = message.data || message;
    if (
      data.address &&
      !areWorkflowAddressesEqual(
        data.address,
        useUiStore.getState().displayedViewAddress
      )
    )
      return;
    if (Object.prototype.hasOwnProperty.call(data, "workflowProperties")) {
      const normalized = normalizeWorkflowProperties(data.workflowProperties);
      settingsStore.setWorkflowProperties(normalized);
      // Incoming messages represent the full working-file workflow properties.
      // Replace rather than merge so cleared overrides from undo/redo actually disappear.
      if (data.previousWorkflowProperties) {
        // Use the transaction's inverse patch. Effective values inherited
        // before the edit must not become authored overrides on undo.
        workflowStore.syncIncomingWorkflowProperties(
          normalizeWorkflowProperties(data.previousWorkflowProperties)
        );
        workflowStore.setUndoWorkflowProperties(normalized);
      } else {
        workflowStore.syncIncomingWorkflowProperties(normalized);
      }
    }
    // A projection's push carries the layer it inherits; outside one there is
    // none. A projection push without one keeps the layer the view published.
    if (data.inheritedLayer) {
      settingsStore.setInheritedWorkflowProperties(
        data.inheritedLayer,
        data.containingWorktreePresets
      );
      settingsStore.setInheritedSettingsDefaults(data.settingsDefaults ?? null);
      workflowStore.syncIncomingContainingWorktreePresets(
        data.containingWorktreePresets ?? {}
      );
    } else if (useUiStore.getState().inlineFrames.length === 0) {
      settingsStore.setInheritedWorkflowProperties(null);
      workflowStore.syncIncomingContainingWorktreePresets(undefined);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_LOADED - Workflow loaded, enable UI
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_LOADED] = () => {
    const settingsStore = useSettingsStore.getState();
    const editorStore = useEditorStore.getState();
    settingsStore.setWorkflowLoaded(true);
    editorStore.setHasActiveQueue(true);
    clearPanelReconnectWatchdog();
    // Deliberately does NOT lift the startup overlay. WORKFLOW_LOADED means "a
    // working file was read and its properties are on screen" — it says nothing
    // about whether the extension has finished starting. On a cold start the panel
    // READY path emits it right after handleClientReady hydrates the persisted
    // view, which on a slow workspace is many seconds before initialize()
    // completes and the deferred auto-load runs. Lifting here handed the user an
    // interactive dashboard during that window, and a workflow they created or
    // switched to in it got overwritten by the arriving auto-load. STARTUP_COMPLETE
    // is the only signal that startup settled, with StartupOverlay's safety
    // timeout as the backstop if it never arrives.
  };

  // --------------------------------------------------------------------------
  // STARTUP_COMPLETE - Extension startup sequence finished (with or without session)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STARTUP_COMPLETE] = () => {
    const { fileName } = useWorkflowStore.getState();
    const { activeWorkflowWorkingFilePath, startupReady } =
      useUiStore.getState();
    WebviewLog.info(
      `[startup] STARTUP_COMPLETE received — overlay already dismissed: ${startupReady}`
    );
    clearPanelReconnectWatchdog();
    useUiStore.getState().setStartupReady(true);
    // The first recent-workflows fetch waits for the handshake to settle rather
    // than firing when the dropdown mounts: in a browser that mount runs before
    // the socket opens, and the shim drops the request (it never queues
    // outbound messages), which left the dropdown showing only running
    // workflows. Asking here also keeps the multi-second lineage scan from
    // competing with the replay that delivers the workflow on screen.
    // Ask on every reconnect too, not just the first: row pushes and summary
    // updates sent while the socket was down (a phone with the page
    // suspended) are gone, and the replay doesn't resend them — a run that
    // finished meanwhile kept its running badge in the dropdown.
    getVsCodeApi().postMessage({ type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS });
    // Snapshot requests sent into a dead socket are never answered either.
    resendPendingSnapshotContentRequests();
    resendPendingAttachments();
    resendPendingExternalFileAccessRequests();
    useMcpManagerStore.getState().resendPendingRequests();
    useAboutStore.getState().refreshIfOpen();
    // If startup completed with no session and no persisted target workflow,
    // auto-create a blank workflow so the user lands on "New Workflow" rather
    // than the "No workflow loaded" empty state.
    // A client with a projection open (reconnect) keeps it: the host refuses
    // CLEAR_WORKFLOW there, and the projection is not an empty session.
    if (
      !fileName &&
      !activeWorkflowWorkingFilePath &&
      useUiStore.getState().inlineFrames.length === 0
    ) {
      getVsCodeApi().postMessage({ type: MESSAGE_TYPES.CLEAR_WORKFLOW });
    }
  };

  // --------------------------------------------------------------------------
  // WORKSPACE_INIT_REQUIRED - ctrlyoke not yet initialized; user must approve
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKSPACE_INIT_REQUIRED] = () => {
    WebviewLog.info("[startup] WORKSPACE_INIT_REQUIRED received");
    useUiStore.getState().setWorkspaceInitRequired(true);
  };

  // --------------------------------------------------------------------------
  // WORKSPACE_FOLDER_REQUIRED - the window has no folder; offer to open one
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKSPACE_FOLDER_REQUIRED] = () => {
    WebviewLog.info("[startup] WORKSPACE_FOLDER_REQUIRED received");
    useUiStore.getState().setWorkspaceFolderRequired(true);
  };

  // --------------------------------------------------------------------------
  // SHOW_LAYOUT_TIP - first-install step 2: panel placement tip
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SHOW_LAYOUT_TIP] = () => {
    WebviewLog.info("[startup] SHOW_LAYOUT_TIP received");
    const store = useUiStore.getState();
    store.setWorkspaceInitRequired(false);
    store.setShowLayoutPreference(true);
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_UNLOADED - Workflow unloaded, disable UI
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_UNLOADED] = () => {
    const settingsStore = useSettingsStore.getState();
    const workflowStore = useWorkflowStore.getState();
    const editorStore = useEditorStore.getState();
    const vscode = getVsCodeApi();
    const activeWorkflowId = useUiStore.getState().activeWorkflowId;

    settingsStore.setWorkflowLoaded(false);
    settingsStore.clearWorkflowProperties();
    if (activeWorkflowId) {
      workflowStore.clearHeadlessApprovalsForWorkflow(activeWorkflowId);
    }
    // No addressed lineage remains after unload. Clear metadata owned by the
    // previously viewed run so a later workflow cannot inherit its lockdown.
    useUiStore.setState({ viewedLineageIsSystemGenerated: false });
    workflowStore.syncIncomingWorkflowProperties({});
    workflowStore.resetWorkflow();
    editorStore.setHasActiveQueue(false);

    // Save new prompt state before resetting so it survives workflow changes.
    // cancelEdit() will restore savedNewPromptState (if editing) or fall back
    // to VS Code persistent state, preserving whatever the user has typed.
    editorStore.saveToVsCodeState(vscode);
    editorStore.cancelEdit();
  };

  // --------------------------------------------------------------------------
  // CONFIG_VALUE - Response to GET_CONFIG request
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CONFIG_VALUE] = (message) => {
    // Config values are typically handled by specific components
    // that requested them. This handler logs for debugging.
    WebviewLog.debug(
      `[MessageHandler] Received CONFIG_VALUE: ${message.key} = ${message.value}`
    );
  };

  // --------------------------------------------------------------------------
  // PRIOR_CONTEXT_PREVIEW_RESULT
  // --------------------------------------------------------------------------
  // GIT_CHANGE_PREVIEW_RESULT removed — browser now uses openToGitRef() →
  // WorkspaceDiffPane; VS Code uses OPEN_GIT_CHANGE → native diff commands.

  handlers[MESSAGE_TYPES.PRIOR_CONTEXT_PREVIEW_RESULT] = (message) => {
    const ref = message.ref as string;
    useUiStore.getState().setContentPreviewModal({
      title: `$${ref} — Prior Context`,
      content: message.content as string,
      language: "xml",
      ref,
    });
  };

  // --------------------------------------------------------------------------
  // MCP_CONFIG_PREVIEW_RESULT
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT] = (message) => {
    const mcpServerName = message.mcpServerName as string;
    if (!message.found) {
      notifyUser(
        `Can't preview — no MCP server named "${mcpServerName}" was found in the ctrlyoke registry`,
        USER_FEEDBACK_SEVERITY.WARNING
      );
      return;
    }
    useUiStore.getState().setContentPreviewModal({
      title: `mcp: ${mcpServerName}`,
      content: message.content as string,
      language: "json",
      ref: mcpServerName,
    });
  };

  // --------------------------------------------------------------------------
  // OUTPUT_HISTORY_LOADED - Load a historical run for display
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.OUTPUT_HISTORY_LOADED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const { history, availableRuns, currentRunIndex } = message;
    if (!history || availableRuns === 0) {
      // History was cleared — reset to live view
      useWorkflowStore.getState().clearHistoryOutputs();
      useUiStore.getState().clearHistoryView();
    } else {
      const workflowStore = useWorkflowStore.getState();
      const uiStore = useUiStore.getState();
      // A run at index 0 is "live" only when both the webview and the history
      // manifest agree it is still active. If the manifest was already
      // finalised as "completed" before a delayed history reply arrives,
      // trusting only the webview state would silently drop the history —
      // causing the last step to vanish until the user navigates away and back.
      const isLiveCurrentRun =
        currentRunIndex === 0 &&
        isWorkflowActive(workflowStore.executionState) &&
        isWorkflowActive(history.executionState);

      if (isLiveCurrentRun) {
        // Seed the complete persisted timeline into live output, preserving
        // any buffered events that arrived while the history was loading.
        workflowStore.hydrateLiveRunHistory(history);
        uiStore.clearHistoryView();
        return;
      }

      WebviewLog.debug(
        `[MessageHandler] OUTPUT_HISTORY_LOADED: availableRuns=${availableRuns}, currentRunIndex=${currentRunIndex}`
      );
      workflowStore.loadHistoryRun(history);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_VIEW_IDENTITY - authoritative address/revisions after a write
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY] = (message) => {
    const {
      address,
      runDirectory,
      definitionRevision,
      descriptorRevision,
      isSystemGenerated,
    } = message;
    if (!address) return;
    const ui = useUiStore.getState();
    // A run view switch that is still in flight owns the address, so identity
    // for a *different* address would re-point the client at the run it is
    // navigating away from. Identity for the address being switched to is the
    // answer to that switch, not a straggler — and gating on the address rather
    // than on "any request pending" is what keeps a lost or rejected run-view
    // response from suppressing every later revision update.
    if (
      ui.pendingRunViewRequestId !== null &&
      ui.displayedViewAddress !== null &&
      !areWorkflowAddressesEqual(address, ui.displayedViewAddress)
    ) {
      return;
    }
    if (typeof definitionRevision === "number") {
      useExecutionPreviewStore
        .getState()
        .observeDefinitionRevision(address, definitionRevision, true);
    }
    ui.setDisplayedViewIdentity(
      address,
      definitionRevision ?? 1,
      descriptorRevision ?? 1,
      runDirectory,
      isSystemGenerated
    );
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_ACTION_FAILED - addressed view/mutation/run action was rejected
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_ACTION_FAILED] = (message) => {
    const uiStore = useUiStore.getState();
    // Retire the request this failure answers; otherwise the client keeps
    // waiting for a snapshot that will never arrive. Roll back rather than
    // merely retire: the request already moved the displayed address
    // optimistically, so dropping it alone would leave the header naming the
    // workflow that failed to load while the panels still render the previous
    // one. A rejected navigation has to end on the view the client is actually
    // showing — the toast below is what tells the user it did not happen.
    const answersPendingRequest =
      !!message.requestId &&
      uiStore.pendingRunViewRequestId === message.requestId;
    if (answersPendingRequest) {
      uiStore.rollbackRunViewLoad();
    }
    // A link into a deleted run is stale, not broken: say so calmly and stay
    // on the view the user was on.
    if (message.reason === WORKFLOW_ACTION_FAILURE_REASONS.RUN_UNAVAILABLE) {
      notifyUser(message.error, USER_FEEDBACK_SEVERITY.INFO);
    } else {
      notifyUser(
        `Failed to ${message.action}: ${message.error}`,
        USER_FEEDBACK_SEVERITY.ERROR
      );
    }
    if (message.requestId) {
      useRunSummaryCacheStore
        .getState()
        .resolveRunSummariesError(message.requestId, message.error);
    }
  };

  // --------------------------------------------------------------------------
  // SUFFIX_EDIT_CONFIRMATION_REQUIRED - discardContinuation/startNewRunInstead
  // hit unsaved rewound-suffix edits; show our own modal (never a native
  // OS/VS Code dialog) so hosted browser clients can see and act on it too.
  // Mirrors the delete/reset "don't ask me again" settings: when the user has
  // turned the confirmation off, resend the same action with
  // confirmEditedSuffix: true instead of ever surfacing the modal.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED] = (message) => {
    if (
      !useSettingsStore.getState().globalSettings
        .confirmContinuationDiscardOperations
    ) {
      sendMessage(
        message.action === MESSAGE_TYPES.START_NEW_RUN_INSTEAD
          ? MESSAGE_TYPES.START_NEW_RUN_INSTEAD
          : MESSAGE_TYPES.DISCARD_CONTINUATION,
        {
          address: message.address,
          expectedDefinitionRevision: message.expectedDefinitionRevision,
          expectedDescriptorRevision: message.expectedDescriptorRevision,
          confirmEditedSuffix: true,
        }
      );
      return;
    }
    useUiStore.getState().setSuffixEditConfirmation({
      action: message.action,
      address: message.address,
      expectedDefinitionRevision: message.expectedDefinitionRevision,
      expectedDescriptorRevision: message.expectedDescriptorRevision,
    });
  };

  // --------------------------------------------------------------------------
  // RUN_SUMMARIES_LOADED - manifest-only run listing for one lineage's
  // run-panel drill-in (never switches the client's own displayed view)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.RUN_SUMMARIES_LOADED] = (message) => {
    useRunSummaryCacheStore.getState().resolveRunSummaries(message);
  };

  handlers[MESSAGE_TYPES.WORKTREE_MERGE_RESULT] = (message) => {
    if (!message.address || !message.worktree) return;
    const uiStore = useUiStore.getState();
    if (
      !areWorkflowAddressesEqual(message.address, uiStore.appliedViewAddress)
    ) {
      return;
    }
    useUiStore
      .getState()
      .updateRunSummaryWorktree(message.address.runRef, message.worktree);
    useWorkflowStore.getState().updateHistoryWorktree(message.worktree);
  };

  // EXECUTION_PREVIEW_RESULT - one request-correlated, redacted snapshot
  handlers[MESSAGE_TYPES.EXECUTION_PREVIEW_RESULT] = (message) => {
    useExecutionPreviewStore.getState().resolve(message);
  };

  // --------------------------------------------------------------------------
  // RUN_VIEW_LOADED - one addressed definition/settings/output snapshot
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.RUN_VIEW_LOADED] = (message) => {
    const {
      address,
      workingFile,
      history: rawHistory,
      runSummaries,
      workflowProperties,
      executionRunRef,
      pendingRewind,
      liveState,
    } = message;
    if (!address || !workingFile) return;
    // A child run's snapshot belongs to the innermost run-mode frame only: one
    // built before Back (or for a level no longer shown) must not paint over
    // the view the client returned to.
    if (
      address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE &&
      !isTopRunModeFrameAddress(useUiStore.getState(), address)
    ) {
      WebviewLog.debug(
        "[RUN_VIEW_LOADED] dropping a child-run snapshot for a frame that is not on top"
      );
      return;
    }
    // A paged history ships CLI aggregates as `structured.pagedEventRefs`
    // (indices into the activity events *as received*). Expand them here, once,
    // before the history reaches workflowStore and before any live event can
    // merge into `activityEntries`. Expansion is pure (copy-on-write), so doing
    // it ahead of the handler's gates changes nothing when one returns early.
    const history: WorkflowOutputHistory | null | undefined =
      message.pagedHistory && rawHistory
        ? expandPagedAggregateEvents(rawHistory)
        : rawHistory;
    const incomingDefinitionRevision = workingFile.definitionRevision ?? 1;
    // A run-mode inline frame's snapshot is the *child's* run file, addressed
    // by the INLINE address: its definition revision is not the base's, so the
    // monotonic-revision guards and the revision bookkeeping below leave the
    // base's revisions (which the next mutation names) alone.
    const isInlineRunSnapshot =
      address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
    // A late response from a previous selector click must not overwrite the
    // most recently requested address.
    const uiStore = useUiStore.getState();
    const isRetiredLateRequest =
      uiStore.pendingRunViewRequestId === null &&
      !!message.requestId &&
      message.requestId === uiStore.retiredRunViewRequestId;
    // Client-initiated run switches carry a request ID, so only the latest
    // requested snapshot may update the optimistic view. Replays caused by a
    // newly loaded workflow have no request ID and must replace the prior
    // workflow's address instead of being mistaken for stale selector output.
    if (
      (uiStore.pendingRunViewRequestId !== null &&
        message.requestId !== uiStore.pendingRunViewRequestId) ||
      (uiStore.pendingRunViewRequestId === null &&
        message.requestId &&
        !isRetiredLateRequest)
    ) {
      return;
    }
    // Requestless snapshots are also produced by replay/invalidation paths. A
    // snapshot can start reading a run before an append, then finish loading its
    // timeline after STEPS_EXTENDED has already advanced the same run in the
    // client. Request IDs cannot order those internal snapshots, so preserve the
    // per-address monotonic definition head here. Equal revisions must not shrink
    // the step list either: live queue growth reaches the client before the
    // follow-up WORKFLOW_VIEW_IDENTITY is published when execution completes.
    // Compared against the address whose *content* is actually loaded into
    // workflowStore, not the optimistic navigation target. An identity-only
    // publish (WORKFLOW_VIEW_IDENTITY) can advance displayedViewAddress/
    // displayedDefinitionRevision to a new workflow without ever applying its
    // snapshot — comparing against displayedViewAddress here would then treat
    // the *previous* workflow's still-resident content as "the current
    // address" and permanently reject the real snapshot as regressive.
    const isCurrentAddress = areWorkflowAddressesEqual(
      address,
      uiStore.appliedViewAddress
    );
    // The *applied* revision, not the displayed one: a WORKFLOW_VIEW_IDENTITY
    // published ahead of this snapshot (every run-addressed write does that, so
    // the client can act on the write immediately) has already advanced the
    // displayed value to exactly what this snapshot carries, and comparing
    // against it would classify the snapshot as a content-free replay — or, for
    // a write that removed a step, discard it as regressive.
    const currentDefinitionRevision = uiStore.appliedDefinitionRevision;
    const currentDescriptorRevision = uiStore.displayedDescriptorRevision;
    const currentStepCount = useWorkflowStore.getState().steps.length;
    const incomingStepCount = workingFile.steps?.length ?? 0;
    const isAuthorizedDefinitionRollback =
      currentDefinitionRevision !== null &&
      message.definitionRollback?.fromRevision === currentDefinitionRevision &&
      incomingDefinitionRevision < currentDefinitionRevision &&
      (currentDescriptorRevision === null ||
        message.descriptorRevision >= currentDescriptorRevision);
    if (
      !message.requestId &&
      isCurrentAddress &&
      !isInlineRunSnapshot &&
      isRegressiveDefinitionSnapshot(
        incomingDefinitionRevision,
        currentDefinitionRevision,
        incomingStepCount,
        currentStepCount
      ) &&
      !isAuthorizedDefinitionRollback
    ) {
      WebviewLog.debug(
        `[RUN_VIEW_LOADED] ignoring regressive snapshot for ${address.workflowKey}: ` +
          `revision ${incomingDefinitionRevision}/${currentDefinitionRevision}, ` +
          `steps ${incomingStepCount}/${currentStepCount}`
      );
      // The definition portion is stale, but the snapshot's descriptorRevision
      // is monotonic lineage state that may still be newer than what the client
      // holds (a rewind bumps the descriptor even when the definition read
      // raced the write). Adopting it here is what keeps Discard/Continue from
      // being rejected with a superseded descriptor revision after the full
      // snapshot was dropped.
      if (typeof message.descriptorRevision === "number") {
        uiStore.adoptDescriptorRevision(address, message.descriptorRevision);
      }
      return;
    }
    useExecutionPreviewStore
      .getState()
      .observeDefinitionRevision(address, incomingDefinitionRevision, true);
    const openSaveDialog = useUiStore.getState().saveWorkflowDialogData;
    if (
      openSaveDialog &&
      (openSaveDialog.address.workflowKey !== address.workflowKey ||
        openSaveDialog.address.kind !== address.kind ||
        (openSaveDialog.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          openSaveDialog.address.runRef !== address.runRef))
    ) {
      // A dialog is a snapshot action. Never let it survive an addressed view
      // switch and accidentally apply a late path check/save response to N+1.
      useUiStore.getState().closeSaveWorkflowDialog();
    }
    // A same-view replay (same address, same definition revision, not a
    // rollback) re-describes the workflow the store already holds — e.g. a
    // run-view invalidation or reconnect. Preserve live output and runtime
    // state so unchanged rows keep their identities and nothing in the output
    // pane redraws. Anything else is a genuine view change and clears runtime
    // state as before.
    const isSameViewReplay = isInlineRunSnapshot
      ? isRunModeSnapshotReplay(address) && !message.definitionRollback
      : isCurrentAddress &&
        currentDefinitionRevision !== null &&
        incomingDefinitionRevision === currentDefinitionRevision &&
        !message.definitionRollback;
    // The undo history is scoped to the *address*, not to a revision of it.
    // Every run-addressed write pushes a full invalidation snapshot back to
    // the client that made it, one revision ahead of the applied head, so
    // reusing `isSameViewReplay` here made the client's own edit wipe the undo
    // entry it had just recorded — and made the first undo wipe the rest of
    // the stack, redo included. A rollback (Discard) does restart the epoch:
    // its past states describe revisions that no longer exist.
    //
    // A joined child's editable run-mode frame is the same case: its own
    // commit republishes its snapshot, and the history must survive that. The
    // frame's INLINE address is applied by the view message before any
    // snapshot arrives, so `isCurrentAddress` cannot tell a new frame from a
    // republish there; `isRunModeSnapshotReplay` can (a new epoch resets it),
    // so entering another frame, attempt or pass still starts fresh.
    const preserveUndoHistory = isInlineRunSnapshot
      ? isRunModeSnapshotReplay(address) &&
        isEditableRunModeState(uiStore) &&
        !message.definitionRollback
      : isCurrentAddress && !message.definitionRollback;
    // The selected address was set optimistically before this asynchronous
    // snapshot arrived. Clearing it here briefly records an addressless route,
    // which makes Back/Forward require several clicks to cross one run switch.
    // Keep the address stable while resetting the remaining workflow-local UI.
    applyWorkflowChange({
      preserveViewAddress: true,
      // history (when present) is immediately re-applied below — replaced by
      // loadHistoryRun or nulled by hydrateLiveRunHistory — so pre-clearing
      // would only break structural sharing for identical replays.
      skipHistoryOutputsClear: Boolean(history),
    });
    const runtime = workingFile._runtime;
    // The addressed run view sends the run's own definition file, where each
    // step's completion status lives in its own _runtime.terminalStatus
    // rather than in a separate results array (unlike the live-queue-backed
    // FILE_SELECTED/SESSION_RESTORED messages). Derive results from that
    // per-step runtime so completed/failed/cancelled/skipped chips still
    // render their status border after loading a run view.
    const currentIndex = liveState?.currentIndex ?? runtime?.currentIndex ?? 0;
    const results = deriveStepStatusesFromRuntime(
      liveState?.steps ?? workingFile.steps ?? [],
      currentIndex,
      liveState?.executionState ?? runtime?.executionState,
      STEP_STATUS.SENT,
      runtime?.finalStep?.phase
    ).map((status) => ({ status }));
    // Guard against a requestless snapshot regressing a genuinely live
    // execution state. `readAddressedRunView` reads the run's working file
    // straight off disk, and a snapshot for the same address can be built
    // from a moment before the executor persisted RUNNING (the comment on
    // `publishRunViewToClients` documents this exact disk-read race for
    // draft->run promotion) — landing after EXECUTION_STARTED/
    // EXECUTION_STATE_CHANGED already set the live state and silently
    // reverting the header's badge back to idle. A message carrying a
    // requestId is a client-initiated request and is always trusted as-is.
    //
    // Deliberately NOT gated on isCurrentAddress or a same-lineage
    // (workflowKey) match against `appliedViewAddress`: that address is only
    // ever set by this same handler (`ui.markViewAddressApplied` below), so a
    // lineage's very first-ever RUN_VIEW_LOADED — e.g. a brand-new workflow
    // whose draft never got its own applied view before "Run" promoted it —
    // has no prior appliedViewAddress to match against, and the guard would
    // silently never engage for exactly the promotion race it exists to
    // catch. The backend only ever pushes a requestless RUN_VIEW_LOADED to
    // the client that owns the executing instance in the first place
    // (`readAddressedRunView`/`deliverRunView` target a specific client), so
    // by the time one reaches here it is already known to be for this
    // client's own workflow — no extra address check is needed to trust it.
    //
    // It IS gated on the snapshot describing the run the backend is still
    // executing, which `executionRunRef` reports in this very message from
    // live in-memory registry state (never from disk, so it cannot lose the
    // same race). Only such a snapshot can be a stale read of an execution
    // that is still under way. Without that gate the guard also swallowed a
    // *genuine* completion: a mobile PWA resumed after the workflow finished
    // reconnects holding a live-looking RUNNING state it never saw retired,
    // and the reconnect snapshot — requestless, and correctly reporting
    // COMPLETED — was rejected as stale. That left the client permanently
    // "running" with no live output, which `OutputSection` then reads as a
    // live run and wipes the just-loaded history for, blanking the output
    // pane until the user switched workflows and back.
    const currentExecutionState = useWorkflowStore.getState().executionState;
    const snapshotDescribesLiveExecution =
      executionRunRef !== undefined &&
      (address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
        address.runRef === executionRunRef);
    const isStaleExecutionStateRegression =
      !message.requestId &&
      snapshotDescribesLiveExecution &&
      isWorkflowActive(currentExecutionState) &&
      !isWorkflowActive(
        liveState?.executionState ??
          runtime?.executionState ??
          EXECUTION_STATES.IDLE
      );
    const resolvedExecutionState = isStaleExecutionStateRegression
      ? currentExecutionState
      : (liveState?.executionState ?? runtime?.executionState);
    if (isStaleExecutionStateRegression) {
      WebviewLog.debug(
        `[RUN_VIEW_LOADED] ignoring stale executionState=${liveState?.executionState ?? runtime?.executionState ?? "(none)"} ` +
          `for ${address.workflowKey}: keeping live state=${currentExecutionState}`
      );
    }
    useWorkflowStore.getState().loadWorkflow({
      fileName: message.workflowName ?? address.workflowKey,
      workflowName: message.workflowName ?? address.workflowKey,
      steps: liveState?.steps ?? workingFile.steps ?? [],
      parallelGroups:
        liveState?.parallelGroups ?? workingFile.parallelGroups ?? [],
      executionState: resolvedExecutionState,
      pauseReason: isStaleExecutionStateRegression
        ? useWorkflowStore.getState().pauseReason
        : (liveState?.pauseReason ?? runtime?.pauseReason),
      currentStep: liveState?.currentIndex ?? runtime?.currentIndex,
      // Live-only — never persisted to `_runtime`, so absent whenever this
      // snapshot has no bound instance (see RunViewLoadedMessage.activeStepIndices).
      // Falls back to `[]` like every other loadWorkflow caller: a run with no
      // live instance genuinely has no step actively executing.
      activeStepIndices: message.activeStepIndices ?? [],
      results: liveState?.results ?? results,
      finalStep: liveState?.finalStep ?? workingFile.finalStep ?? null,
      finalStepStatus:
        liveState?.finalStepRuntime?.status ??
        runtime?.finalStep?.status ??
        null,
      finalStepLoopCount:
        liveState?.finalStepRuntime?.loopCount ??
        runtime?.finalStep?.loopCount ??
        0,
      finalStepPhase:
        liveState?.finalStepRuntime?.phase ?? runtime?.finalStep?.phase ?? null,
      schemaWarnings: liveState?.schemaWarnings,
      preserveLiveOutput: isSameViewReplay,
      preserveUndoHistory,
    });
    const normalized = normalizeWorkflowProperties(
      isInlineRunSnapshot && isEditableRunModeState(uiStore)
        ? workflowProperties
        : (liveState?.workflowProperties ?? workflowProperties)
    );
    useSettingsStore.getState().setWorkflowProperties(normalized);
    useWorkflowStore.getState().syncIncomingWorkflowProperties(normalized);
    // Back out of an inline projection: this is the base the client was sent
    // to, so the history it had before the first frame opened comes back.
    if (!isInlineRunSnapshot) restoreInlineBaseReturn(address);
    const ui = useUiStore.getState();
    // The base's own revisions stay the ones the next mutation names.
    const baseDefinitionRevision = isInlineRunSnapshot
      ? (uiStore.appliedDefinitionRevision ?? incomingDefinitionRevision)
      : incomingDefinitionRevision;
    const displayedRevisions = {
      definitionRevision: isInlineRunSnapshot
        ? (uiStore.displayedDefinitionRevision ?? incomingDefinitionRevision)
        : (workingFile.definitionRevision ?? 1),
      descriptorRevision: message.descriptorRevision,
    };
    // workflowStore now genuinely holds this address's content — record it
    // separately from the optimistic displayedViewAddress below so a later
    // requestless snapshot's stale-check has an honest baseline.
    ui.markViewAddressApplied(address, baseDefinitionRevision);
    const shownRun = shownRunAddressOfView(address, uiStore.inlineFrames);
    if (shownRun) {
      useWorkflowStore
        .getState()
        .setOutputBookmarks(
          shownRun,
          message.bookmarks ?? [],
          message.bookmarksReadOnly ?? false
        );
    } else {
      useWorkflowStore.getState().clearOutputBookmarks();
    }
    if (isInlineRunSnapshot) markRunModeSnapshotApplied(address);
    ui.setDisplayedRunView(
      address,
      runSummaries,
      executionRunRef,
      displayedRevisions,
      pendingRewind ?? runtime?.pendingRewind,
      message.runDirectory,
      message.isSystemGenerated
    );
    useUiStore.setState({
      shownRunSummary: message.shownRunSummary ?? null,
      childRunRows: message.childRunRows ?? [],
      runWarnings: message.runWarnings ?? [],
      resolvedWorkflowSources: message.resolvedWorkflowSources ?? {},
      shownRunBoundLive: isInlineRunSnapshot && liveState !== undefined,
    });
    ui.setDefinitionChangedOutside(
      message.definitionChangedOutside
        ? { address, ...message.definitionChangedOutside }
        : null
    );
    ui.clearPendingRunViewLoad();
    if (isRetiredLateRequest) {
      useUiStore.setState({ retiredRunViewRequestId: null });
    }
    // A rewind starts a new, suffix-only editing epoch. Re-baselining here
    // prevents zundo from crossing into the full-runtime pre-rewind state.
    if (pendingRewind ?? runtime?.pendingRewind) {
      useWorkflowStore.temporal.getState().clear();
    }
    // Bodies for a paged history go into their own store ahead of the history
    // landing in workflowStore, so rows built from the stubs can already find
    // the initial pages. Unpaged or absent history empties the store.
    const seededPageIds = useRunViewPagesStore.getState().applyRunView({
      address,
      pagedHistory: history ? message.pagedHistory : false,
      nextSequence: message.nextSequence,
      pageTable: message.pageTable,
      initialPages: message.initialPages,
    });
    if (history && message.pagedHistory) {
      const table: RunViewPageTableEntry[] = message.pageTable ?? [];
      WebviewLog.info(
        `[RunViewPaging] paged run view for ${address.workflowKey}: ` +
          `pages=${table.length} tableBytes=${table.reduce((sum, page) => sum + page.bytes, 0)} ` +
          `initialPages=${seededPageIds.length} nextSequence=${message.nextSequence}`
      );
    }
    if (history) {
      // A run-mode frame bound to the live child instance carries its state
      // (`liveState`); a stored child run has none.
      const isExecutionRun = isInlineRunSnapshot
        ? liveState !== undefined
        : address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          executionRunRef !== undefined &&
          address.runRef === executionRunRef;
      if (isExecutionRun) {
        // An executing run is a live view, but its persisted timeline is still
        // the authoritative baseline. Hydrate that complete history before the
        // backend overlays output captured after the snapshot read.
        useWorkflowStore.getState().hydrateLiveRunHistory(history);
        ui.clearHistoryView();
      } else {
        useWorkflowStore.getState().loadHistoryRun(history);
      }
    }
    const pendingNavigation = ui.pendingHistorySearchNavigation;
    if (pendingNavigation?.findQuery) {
      // OutputSection shows a hidden result, once the run's attempts are known.
      ui.setPendingFindRequest({
        query: pendingNavigation.findQuery,
        preferredTarget: pendingNavigation.target,
        ...pickOutputAttempt(pendingNavigation),
      });
      ui.setPendingHistorySearchNavigation(null);
    }
  };

  // --------------------------------------------------------------------------
  // OUTPUT_BOOKMARKS_UPDATED - the shown run's full bookmark list
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED] = (message) => {
    const current = useWorkflowStore.getState().outputBookmarksRunAddress;
    if (!current || !isSameRunAddress(current, message.run)) {
      return;
    }
    useWorkflowStore
      .getState()
      .setOutputBookmarks(
        message.run,
        message.bookmarks,
        message.bookmarksReadOnly ?? false
      );
  };

  // --------------------------------------------------------------------------
  // RUN_VIEW_PAGES_LOADED - bodies for a paged run view (one store update)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED] = (message) => {
    const { requestId, address, nextSequence, pages } =
      message as RunViewPagesLoadedMessage;
    if (!address || !pages) return;
    const applied = useRunViewPagesStore
      .getState()
      .receivePages({ requestId, address, nextSequence, pages });
    if (!applied) {
      WebviewLog.debug(
        `[RunViewPaging] ignoring pages for ${address.workflowKey}: ` +
          `nextSequence=${nextSequence} request=${requestId}`
      );
      return;
    }
    const ids = Object.keys(pages);
    WebviewLog.info(
      `[RunViewPaging] pages arrived request=${requestId} pages=${ids.length} ` +
        `resident=${useRunViewPagesStore.getState().residentBytes}`
    );
  };

  handlers[MESSAGE_TYPES.FIND_IN_RUN_VIEW_RESULT] = (message) => {
    receiveRunViewFindResult(message as FindInRunViewResultMessage);
  };

  // --------------------------------------------------------------------------
  // SEARCH_HISTORY_ERROR - User-correctable history search errors
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SEARCH_HISTORY_ERROR] = (message) => {
    const error = message as SearchHistoryErrorMessage;
    const uiStore = useUiStore.getState();
    if (
      uiStore.historySearchQuery.trim() !== error.query ||
      uiStore.historySearchRegex !== error.regex
    ) {
      return;
    }
    uiStore.setHistorySearchError(error.message);
  };

  // --------------------------------------------------------------------------
  // SEARCH_HISTORY_RESULTS - Global history search matches
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SEARCH_HISTORY_RESULTS] = (message) => {
    const {
      results,
      query,
      offset,
      totalCount,
      countState,
      indexState,
      listingId,
    } = message as {
      results: HistorySearchResult[];
      query: string;
      listingId: string;
      offset?: number;
      totalCount?: number;
      countState?: "exact" | "atLeast";
      indexState?: "ready" | "building" | "fallback";
    };
    const uiStore = useUiStore.getState();
    // Compared trimmed: the store holds the raw input value, while a request
    // (and so the response echoing it back) always carries the trimmed query.
    // Untrimmed, a single trailing space made every response for that query
    // look superseded and get dropped, leaving the drawer spinning forever.
    if (
      uiStore.historySearchQuery.trim() !== query ||
      uiStore.historySearchListingId !== listingId
    ) {
      return;
    }
    uiStore.setHistorySearchResults(results, false, {
      // Offset 0 is the first page of a new listing and replaces it; any
      // later offset merges into the sparse listing already on screen.
      offset: offset ? offset : undefined,
      totalCount,
      countState,
      indexState,
    });
  };

  // --------------------------------------------------------------------------
  // SEARCH_HISTORY_PARTIAL_RESULTS - Interim matches while a scan is still
  // running (see HistorySearchIndexService's onPartialResultsFound). Applied
  // the same way as the final response, except loading stays true: the scan
  // this push came from hasn't finished, so more rows (or a larger total) may
  // still be coming.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SEARCH_HISTORY_PARTIAL_RESULTS] = (message) => {
    const {
      results,
      query,
      offset,
      totalCount,
      countState,
      indexState,
      listingId,
    } = message as {
      results: HistorySearchResult[];
      query: string;
      listingId: string;
      offset?: number;
      totalCount?: number;
      countState?: "exact" | "atLeast";
      indexState?: "ready" | "building" | "fallback";
    };
    const uiStore = useUiStore.getState();
    // Same guard as the final response: a push that arrives after its query
    // was superseded (the user kept typing, or issued a new search) must not
    // land on top of whatever the current query has already shown.
    if (
      uiStore.historySearchQuery.trim() !== query ||
      uiStore.historySearchListingId !== listingId
    ) {
      return;
    }
    uiStore.setHistorySearchResults(results, true, {
      offset: offset ? offset : undefined,
      totalCount,
      countState,
      indexState,
    });
  };

  // --------------------------------------------------------------------------
  // SEARCH_INDEX_REBUILD_PROGRESS - Pushed while a search is blocked on a
  // full, synchronous index rebuild (see HistorySearchIndexService.rebuild)
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SEARCH_INDEX_REBUILD_PROGRESS] = (message) => {
    const { processedRuns, totalRuns } = message as {
      processedRuns: number;
      totalRuns: number;
    };
    useUiStore
      .getState()
      .setHistorySearchRebuildProgress({ processedRuns, totalRuns });
  };

  // --------------------------------------------------------------------------
  // OPEN_HISTORY_SEARCH - Open global history search drawer
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.OPEN_HISTORY_SEARCH] = () => {
    useUiStore.getState().openHistorySearch();
  };

  // --------------------------------------------------------------------------
  // STEP_LIMIT_REACHED - Workflow reached its step limit
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STEP_LIMIT_REACHED] = (message) => {
    const store = useWorkflowStore.getState();
    const entry: OrderedStatusHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      statusMessage: {
        message: `Step limit reached: ${message.currentSteps}/${message.maxSteps}`,
        severity: "warning",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: store.liveSequence,
      localSequence: true,
    };
    store.appendLiveEntry(entry);
  };

  // --------------------------------------------------------------------------
  // EXECUTION_TIME_LIMIT_REACHED - Execution hit time limit
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.EXECUTION_TIME_LIMIT_REACHED] = (message) => {
    const store = useWorkflowStore.getState();
    const entry: OrderedStatusHistoryEntry = {
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      statusMessage: {
        message: `Execution time limit reached: ${message.elapsedSeconds}/${message.maxSeconds}s (${message.completedCount}/${message.totalCount} prompts)`,
        severity: "warning",
        timestamp: Date.now(),
      },
      timestampMs: Date.now(),
      sequence: store.liveSequence,
      localSequence: true,
    };
    store.appendLiveEntry(entry);

    applyExecutionState(EXECUTION_STATES.STOPPED);
  };

  // --------------------------------------------------------------------------
  // SAVE_WORKFLOW_DIALOG_DATA - Extension responded with defaults; open dialog
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SAVE_WORKFLOW_DIALOG_DATA] = (message) => {
    const uiStore = useUiStore.getState();
    // Save copies what is shown, so the dialog opens only on that same view.
    if (
      !areWorkflowAddressesEqual(uiStore.displayedViewAddress, message.address)
    ) {
      return;
    }
    uiStore.openSaveWorkflowDialog({
      requestId: message.requestId,
      address: message.address,
      title: message.title,
      subtitle: message.subtitle,
      defaultPath: message.defaultPath,
      defaultFormat: message.defaultFormat,
    });
  };

  handlers[MESSAGE_TYPES.RUN_EXPORT_INFO] = (message) => {
    useUiStore.getState().openRunExportDialog({
      requestId: message.requestId,
      address: message.address,
      workflowName: message.workflowName,
      defaultPath: message.defaultPath,
      continuable: message.continuable,
      hasBookmarks: message.hasBookmarks,
      changedFiles: message.changedFiles,
    });
  };

  handlers[MESSAGE_TYPES.RUN_EXPORTED] = (message) => {
    useUiStore.getState().updateRunExportDialog(message.requestId, {
      result: {
        bundleDir: message.bundleDir,
        eventCount: message.eventCount,
        continuable: message.continuable,
        changedFiles: message.changedFiles,
        redaction: message.redaction,
        externalPaths: message.externalPaths,
        warnings: message.warnings,
      },
      error: undefined,
      exporting: false,
    });
  };

  handlers[MESSAGE_TYPES.RUN_EXPORT_FAILED] = (message) => {
    const store = useUiStore.getState();
    if (store.runExportDialogData?.requestId !== message.requestId) {
      notifyUser(
        `Run export failed: ${message.error}`,
        USER_FEEDBACK_SEVERITY.ERROR
      );
      return;
    }
    store.updateRunExportDialog(message.requestId, {
      error: message.error,
      exporting: false,
    });
  };

  handlers[MESSAGE_TYPES.RUN_IMPORT_PREVIEW] = (message) => {
    useUiStore.getState().openRunImportDialog({
      requestId: message.requestId,
      bundleDir: message.bundleDir,
      preview: message.preview,
      error: message.error,
    });
  };

  handlers[MESSAGE_TYPES.RUN_IMPORT_RESULT] = (message) => {
    const store = useUiStore.getState();
    if (message.error) {
      store.updateRunImportDialog(message.requestId, {
        importing: false,
        error: message.error,
      });
      return;
    }
    if (store.runImportDialogData?.requestId === message.requestId) {
      store.closeRunImportDialog();
    }
  };

  // --------------------------------------------------------------------------
  // SAVE_PATH_CHECKED - consume only the dialog's latest path request.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SAVE_PATH_CHECKED] = (message) => {
    useUiStore.getState().resolveSavePathCheck({
      requestId: message.requestId,
      path: message.path,
      address: message.address,
      exists: message.exists,
      bundlePreview: message.bundlePreview,
      planChanged: message.planChanged,
      error: message.error,
    });
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_SAVED - File was written successfully; close dialog + toast
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_SAVED] = (message) => {
    const uiStore = useUiStore.getState();
    if (uiStore.saveWorkflowDialogData?.requestId !== message.requestId) {
      return;
    }
    uiStore.closeSaveWorkflowDialog();
    // Extract filename for a concise toast
    const fileName = message.filePath.split(/[/\\]/).pop() ?? message.filePath;
    notifyUser(`Saved as ${fileName}`, USER_FEEDBACK_SEVERITY.SUCCESS);
    for (const warning of message.warnings ?? []) {
      notifyUser(warning, USER_FEEDBACK_SEVERITY.WARNING);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_SAVE_FAILED - Save failed; close dialog and show error toast
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_SAVE_FAILED] = (message) => {
    const uiStore = useUiStore.getState();
    if (
      message.requestId &&
      uiStore.saveWorkflowDialogData?.requestId !== message.requestId
    ) {
      return;
    }
    if (message.requestId) {
      uiStore.closeSaveWorkflowDialog();
    }
    notifyUser(`Save failed: ${message.error}`, USER_FEEDBACK_SEVERITY.ERROR);
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_SAVED_AS_TEMPLATE - "Save as Template" succeeded; close dialog,
  // refresh the template list so a subsequently opened TemplateModal already
  // shows it, and toast.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_SAVED_AS_TEMPLATE] = (message) => {
    const uiStore = useUiStore.getState();
    if (uiStore.saveWorkflowDialogData?.requestId !== message.requestId) {
      return;
    }
    uiStore.closeSaveWorkflowDialog();
    uiStore.setTemplates(message.templates || []);
    notifyUser("Saved as template", USER_FEEDBACK_SEVERITY.SUCCESS);
  };

  // --------------------------------------------------------------------------
  // WORKFLOWS_LIST - Full list of loaded workflow summaries
  // Only track active workflows in the frontend loadedWorkflows array;
  // COMPLETED/ERROR/STOPPED appear in the output history section instead.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOWS_LIST] = (message) => {
    const all = (message.workflows ?? []) as WorkflowSummary[];
    const active = all.filter((w) => isWorkflowActive(w.executionState));
    WebviewLog.debug(
      `[WORKFLOWS_LIST] received ${all.length} total, ${active.length} active: ${active.map((w) => `inst:${w.id.slice(0, 8)}(name="${w.workflowName || "(empty)"}", state=${w.executionState}, fp=${w.filePath?.split(/[\\/]/).pop() || "?"})`).join(", ") || "(none)"}` +
        (all.length > active.length
          ? ` | filtered out ${all.length - active.length} non-active: ${all
              .filter((w) => !isWorkflowActive(w.executionState))
              .map((w) => `inst:${w.id.slice(0, 8)}(state=${w.executionState})`)
              .join(", ")}`
          : "")
    );
    useUiStore.getState().setLoadedWorkflows(active);
    const activeWorkflowId = useUiStore.getState().activeWorkflowId;
    const activeSummary = all.find((w) => w.id === activeWorkflowId);
    if (activeSummary?.workingFilePath) {
      useUiStore
        .getState()
        .setActiveWorkflowWorkingFilePath(activeSummary.workingFilePath);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_ADDED - New workflow instance entered an active state.
  // The orchestrator now only sends this message once the queue has actually
  // transitioned to an active state (via onDidChangeState), so the summary is
  // always in an active state.  The RUNNING/PAUSED guard below is kept as
  // defensive code.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_ADDED] = (message) => {
    const summary: WorkflowSummary | undefined = message.summary;
    const uiStore = useUiStore.getState();
    WebviewLog.info(
      `[WORKFLOW_ADDED] inst:${summary?.id.slice(0, 8)} name="${summary?.workflowName || "(empty)"}" state=${summary?.executionState} ` +
        `fp=${summary?.filePath?.split(/[\\/]/).pop() || "?"} wfp=${summary?.workingFilePath?.split(/[\\/]/).pop() || "?"} ` +
        `— current loadedWorkflows: [${uiStore.loadedWorkflows.map((w) => `inst:${w.id.slice(0, 8)}(name="${w.workflowName || "(empty)"}", state=${w.executionState})`).join(", ") || "(none)"}]`
    );
    if (summary && isWorkflowActive(summary.executionState)) {
      uiStore.addLoadedWorkflow(summary);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_DISMISSED - Workflow instance was removed
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_DISMISSED] = (message) => {
    const uiStore = useUiStore.getState();
    const dismissed = uiStore.loadedWorkflows.find(
      (w) => w.id === message.workflowId
    );
    WebviewLog.info(
      `[WORKFLOW_DISMISSED] inst:${message.workflowId?.slice(0, 8)} ` +
        `(loadedWorkflows has no matching summary yet; reported name="${dismissed?.workflowName || "(not available)"}" state=${dismissed?.executionState || "?"}) ` +
        `— loadedWorkflows before: [${uiStore.loadedWorkflows.map((w) => `inst:${w.id.slice(0, 8)}`).join(", ") || "(none)"}]`
    );
    if (message.workflowId) {
      uiStore.removeLoadedWorkflow(message.workflowId);
    }
  };

  // --------------------------------------------------------------------------
  // WORKFLOW_SUMMARY_UPDATED - Workflow execution state changed
  // If now active: upsert into loadedWorkflows.
  // If now COMPLETED/ERROR/STOPPED: remove from loadedWorkflows.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.WORKFLOW_SUMMARY_UPDATED] = (message) => {
    const summary: WorkflowSummary | undefined = message.summary;
    if (!summary) return;
    const uiStore = useUiStore.getState();
    if (isWorkflowActive(summary.executionState)) {
      const exists = uiStore.loadedWorkflows.some((w) => w.id === summary.id);
      if (exists) {
        uiStore.updateLoadedWorkflow(summary);
      } else {
        uiStore.addLoadedWorkflow(summary);
      }
    } else if (isExecutionFinished(summary.executionState)) {
      // Workflow reached a terminal state — remove from the running section
      uiStore.removeLoadedWorkflow(summary.id);
    }
    // IDLE: do nothing — transient state during load/clear, not a terminal state

    // The recent-workflows dropdown list otherwise only refreshes on an
    // explicit GET_RECENT_WORKFLOWS round trip (e.g. opening the dropdown),
    // so its row for this lineage would keep showing a stale badge/step count
    // until then. Patch it in place on every transition, not just terminal
    // ones — a run entering PAUSED should update the row just as promptly.
    uiStore.updateRecentWorkflowFromSummary(summary);

    // If this is the currently active workflow, sync workflowStore so the
    // WorkflowStepsPanel stays in sync during CLI watch mode step advances.
    // WorkflowSummary.currentStep is 0-indexed (matches workflowStore.currentStep).
    // Inside an inline workflow the active instance is still the parent's, and
    // its counts and state are the parent's, not the inline workflow's on
    // screen; the summary above still updates the workflow lists.
    if (
      summary.id === uiStore.activeWorkflowId &&
      uiStore.inlineFrames.length === 0 &&
      !isDisplayingNonExecutingRun(uiStore)
    ) {
      const workflowStore = useWorkflowStore.getState();
      workflowStore.setCurrentStep(summary.currentStep);
      workflowStore.setTotalSteps(summary.totalSteps);
      applyExecutionState(summary.executionState, summary.id);
    }
  };

  handlers[MESSAGE_TYPES.WORKSPACE_WORKTREE_OWNERSHIP] = (message) => {
    useUiStore
      .getState()
      .setWorkspaceWorktreeOwnership(message.ownership ?? null);
  };

  // --------------------------------------------------------------------------
  // ACTIVE_WORKFLOW_CHANGED - Active workflow selection changed
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED] = (message) => {
    WebviewLog.info(
      `[ACTIVE_WORKFLOW_CHANGED] workflowId=inst:${message.workflowId?.slice(0, 8)}`
    );
    if (message.workflowId) {
      const uiStore = useUiStore.getState();
      uiStore.setActiveWorkflowId(message.workflowId);
      // A requestless announcement starts an authoritative full-state replay,
      // including a requestless RUN_VIEW_LOADED snapshot. The retained client
      // state may no longer match the address it previously applied (for
      // example, iOS can resume an older React state while uiStore still holds
      // the newer address/revision). Invalidate that content association so
      // the replay snapshot cannot be rejected as a same-address regression
      // against unrelated retained steps/name.
      if (!message.requestId) {
        useUiStore.setState({
          appliedViewAddress: null,
          appliedDefinitionRevision: null,
        });
      }
      // A backend-initiated switch supersedes any in-flight run-view request,
      // and clearing here is also the recovery valve for a stale pending id
      // (its requestless replay would otherwise be suppressed forever). But an
      // addressed switch announces the new instance *before* its own snapshot —
      // clearing then would make the client drop the requestful RUN_VIEW_LOADED
      // it just asked for, freezing the view on the previous workflow.
      if (message.requestId !== uiStore.pendingRunViewRequestId) {
        uiStore.clearPendingRunViewLoad();
      }
    }
    if ("workingFilePath" in message) {
      persistViewedWorkingFilePath(message.workingFilePath);
    }
    // Full state sync comes via SESSION_RESTORED which is already handled
  };

  handlers[MESSAGE_TYPES.INSERT_PROMPT_REFERENCES] = (message) => {
    if (!message.data) {
      return;
    }

    useUiStore.getState().setEditorCollapsed(false);
    const editorStore = useEditorStore.getState();
    editorStore.preparePromptEditorForInsert();
    editorStore.enqueuePromptEditorInsert(message.data);
  };

  // --------------------------------------------------------------------------
  // STEP_UNDO_DATA_UPDATED - Live snapshot metadata after prompt completes
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STEP_UNDO_DATA_UPDATED] = (message) => {
    if (isForInactiveWorkflow(message)) return;
    const workspaceSnapshot = message.workspaceSnapshot;
    const target = message.target;
    if (!target) return;
    if (workspaceSnapshot) {
      useWorkflowStore
        .getState()
        .setWorkspaceSnapshot(target, workspaceSnapshot);
    }
  };

  // --------------------------------------------------------------------------
  // UNDO_PROMPT_RESULT - Result of the restore operation
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.UNDO_PROMPT_RESULT] = (message) => {
    const data = message.data;
    if (!data?.requestId) return;
    useWorkflowStore.getState().setUndoResult(data.requestId, {
      restoredFiles: data.restoredFiles ?? [],
      failedFiles: data.failedFiles ?? [],
      redoInstructions: data.redoInstructions ?? [],
    });
  };

  // --------------------------------------------------------------------------
  // UNDO_RECORD_UPDATED - UndoRecord for a target updated after undo/redo
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.UNDO_RECORD_UPDATED] = (message) => {
    const m = message as UndoRecordUpdatedMessage;
    if (!m.target || !m.undoRecord) return;
    const uiStore = useUiStore.getState();
    if (m.child) {
      const run = {
        workflowKey: m.workflowKey,
        runRef: m.runRef,
        child: m.child,
      } as ChildRunAddress;
      // A client that is showing that child holds its steps and records in the
      // workflow store, like any shown run.
      // Match the applied address for the same in-flight-load reason as the
      // summary push above.
      const shown = shownRunAddressOfView(
        uiStore.appliedViewAddress,
        uiStore.inlineFrames
      );
      if (shown && isSameRunAddress(shown, run)) {
        useWorkflowStore.getState().setUndoRecord(m.target, m.undoRecord);
        useWorkflowStore
          .getState()
          .updateHistoryStepUndoRecord(m.target, m.undoRecord);
      }
      // A loaded history (behind a row's changes dialog) is now stale: re-read
      // it so the dialog and its counts follow the undo.
      if (uiStore.childChangeHistories[childRunChangesKey(run)]) {
        requestChildRunChanges(run);
      }
      return;
    }
    const messageAddress: WorkflowViewAddress = {
      workflowKey: m.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: m.runRef,
    };
    if (
      !areWorkflowAddressesEqual(messageAddress, uiStore.appliedViewAddress)
    ) {
      return;
    }
    useWorkflowStore.getState().setUndoRecord(m.target, m.undoRecord);
    useWorkflowStore
      .getState()
      .updateHistoryStepUndoRecord(m.target, m.undoRecord);
  };

  // --------------------------------------------------------------------------
  // CHILD_RUN_CHANGES - a child attempt's history for its changes dialog
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CHILD_RUN_CHANGES] = (message) => {
    const m = message as ChildRunChangesMessage;
    if (!m.run) return;
    const uiStore = useUiStore.getState();
    if (m.history) {
      uiStore.setChildChangeHistory(childRunChangesKey(m.run), m.history);
      return;
    }
    // The attempt could not be read: do not leave its dialog loading forever.
    if (uiStore.childChangesDialog?.requestId === m.requestId) {
      uiStore.closeChildChangesDialog();
      notifyUser(
        SUB_WORKFLOW_DASHBOARD_LABELS.childChangesUnavailable,
        USER_FEEDBACK_SEVERITY.ERROR
      );
    }
  };

  // --------------------------------------------------------------------------
  // STEP_CHILD_RUNS / CHILD_RUN_DELETED - the "Runs of this step" menu's list
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.STEP_CHILD_RUNS] = (message) => {
    const m = message as StepChildRunsMessage;
    useUiStore.getState().setStepChildRuns(m.requestId, m.entries ?? []);
  };
  handlers[MESSAGE_TYPES.CHILD_RUN_DELETED] = (message) => {
    const m = message as ChildRunDeletedMessage;
    useUiStore.getState().removeStepChildRun(m.run);
  };

  // --------------------------------------------------------------------------
  // SERVER_STARTED - Extension started the server; store URL and running state
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SERVER_STARTED] = (message) => {
    const settingsStore = useSettingsStore.getState();
    settingsStore.setServerRunning(true);
    settingsStore.setServerUrl(message.url ?? null);
    const ips: string[] = Array.isArray(message.availableIps)
      ? message.availableIps
      : [];
    settingsStore.setAvailableIps(ips);
    settingsStore.setServerBoundToAllInterfaces(message.allInterfaces === true);
    // No explicit choice yet: ServerSection defaults to the public hostname
    // only when the running server is bound to all interfaces.
    settingsStore.setSelectedDisplayIp(null);
    settingsStore.setPortFallback(message.portFallback ?? null);
    settingsStore.setServerRunningInfo(message.running ?? null);
    // A browser gets this once it has reconnected after a restart.
    settingsStore.setServerRestart(null);
    // Server started — any previously regenerated token is now in effect
    settingsStore.setLastTokenRegenerated(null);
  };

  handlers[MESSAGE_TYPES.HOSTED_CLIENT_INFO] = (message) => {
    useSettingsStore.getState().setClientIsLocal(message.clientIsLocal);
    if (!standalone || !message.serverVersion) return;

    const pageVersion = window.__ctrlyokeServerVersion;
    if (!pageVersion || pageVersion === message.serverVersion) return;

    const reloadKey = "ctrlyoke-reloaded-server-version";
    let storage: Storage;
    try {
      storage = window.sessionStorage;
      if (storage.getItem(reloadKey) === message.serverVersion) {
        useSettingsStore
          .getState()
          .setServerUpdateVersion(message.serverVersion);
        return;
      }
    } catch {
      useSettingsStore.getState().setServerUpdateVersion(message.serverVersion);
      return;
    }

    const editor = useEditorStore.getState();
    const workspaceViewer = useWorkspaceViewerStore.getState();
    const newStepDraft =
      editor.selectionTarget.kind === EDITOR_TARGET_KINDS.NEW_PROMPT;
    const hasUnsavedEdits =
      (!newStepDraft && editor.isDirty) ||
      workspaceViewer.fileDirty ||
      workspaceViewer.fileSaving ||
      hasPendingAttachmentPlaceholders(editor.promptText) ||
      hasPendingAttachmentPlaceholders(
        editor.savedNewPromptState?.promptText ?? ""
      ) ||
      isTypingAtRisk(document.activeElement);

    if (hasUnsavedEdits) {
      useSettingsStore.getState().setServerUpdateVersion(message.serverVersion);
      return;
    }

    // The editor normally debounces this write by 500 ms. The browser shim's
    // setState writes synchronously to localStorage, so flush it before reload.
    try {
      editor.saveCurrentNewStepDraftToVsCodeState(getVsCodeApi());
    } catch {
      useSettingsStore.getState().setServerUpdateVersion(message.serverVersion);
      return;
    }

    try {
      storage.setItem(reloadKey, message.serverVersion);
    } catch {
      useSettingsStore.getState().setServerUpdateVersion(message.serverVersion);
      return;
    }
    if (window.__cyReload) window.__cyReload();
    else window.location.reload();
  };

  handlers[MESSAGE_TYPES.SERVER_RESTARTING] = (message) => {
    const restart = {
      port: message.port,
      https: message.https,
      loopbackOnly: message.loopbackOnly,
      tokenChanged: message.tokenChanged,
      updatingToVersion: message.updatingToVersion,
    };
    const settingsState = useSettingsStore.getState();
    settingsState.setServerRestart(restart);
    if (!standalone) return;
    const outcome = resolveServerRestartOutcome(
      restart,
      window.location,
      settingsState.clientIsLocal
    );
    expectStandaloneServerRestart(
      outcome.kind === SERVER_RESTART_OUTCOMES.RECONNECT
        ? EXPECTED_SERVER_RESTART_MS
        : UNREACHABLE_SERVER_RESTART_MS
    );
  };

  // --------------------------------------------------------------------------
  // SERVER_STOPPED - Extension stopped the server
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SERVER_STOPPED] = (_message) => {
    const settingsStore = useSettingsStore.getState();
    settingsStore.setServerRunning(false);
    settingsStore.setServerUrl(null);
    settingsStore.setAvailableIps([]);
    settingsStore.setServerBoundToAllInterfaces(false);
    settingsStore.setSelectedDisplayIp(null);
    settingsStore.setPortFallback(null);
    settingsStore.setServerRunningInfo(null);
  };

  // --------------------------------------------------------------------------
  // SERVER_TOKEN_REGENERATED - Token deleted; signal component for in-place flash
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SERVER_TOKEN_REGENERATED] = (_message) => {
    const store = useSettingsStore.getState();
    store.setLastTokenRegenerated(Date.now());
    store.bumpTokenFlashCount();
  };

  // --------------------------------------------------------------------------
  // SERVER_CERT_GENERATED - Self-signed cert written; store metadata for in-place flash
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SERVER_CERT_GENERATED] = (message) => {
    const store = useSettingsStore.getState();
    store.setLastCertGenerated({
      generatedAt: message.generatedAt ?? new Date().toISOString(),
      expiresAt: message.expiresAt ?? "",
      sans: message.sans ?? [],
    });
    store.bumpCertFlashCount();
  };

  // --------------------------------------------------------------------------
  // SERVER_CERT_DOWNLOADED - Native Save dialog flow finished (panel only);
  // fires whether the user saved, cancelled, or the write failed so the
  // download button's pending state always clears.
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.SERVER_CERT_DOWNLOADED] = (message) => {
    const store = useSettingsStore.getState();
    store.setLastCertDownloadSaved(!!message.saved);
    store.bumpCertDownloadFlashCount();
    if (message.error) {
      notifyUser(message.error, USER_FEEDBACK_SEVERITY.ERROR);
    }
  };

  // --------------------------------------------------------------------------
  // CAPTURE_THEME_VARS - Extension wants the webview to capture --vscode-* CSS vars
  // --------------------------------------------------------------------------
  handlers[MESSAGE_TYPES.CAPTURE_THEME_VARS] = (_message) => {
    captureAndSendThemeVars(getVsCodeApi());
  };

  // CLIENT_ID_ASSIGNED - Extension tells this client its own identity.
  // This is connection lifecycle state, not terminal transport.
  handlers[MESSAGE_TYPES.CLIENT_ID_ASSIGNED] = (message: any) => {
    const { clientId } = message;
    if (!clientId) return;

    // READY replays pending requests for the client's addressed workflow.
    // Drop cached requests first so removals missed during reconnect cannot
    // leave stale approval cards behind.
    useWorkflowStore.getState().clearHeadlessApprovals();

    // Signal the HTML-level handshake watchdog that the extension connection
    // succeeded so it does not retry the handshake unnecessarily.
    window.__ctrlyokePanelHandshakeDone = true;
    clearFreshPageReadySent();
    clearPanelReconnectWatchdog();
    useUiStore.getState().setMyClientId(clientId as string);
    reissueRunViewLoadAfterHostedReconnect();
  };

  // ========================================================================
  // TERMINAL I/O
  // ========================================================================

  registerTerminalHandlers(handlers);
  registerInlineProjectionHandlers(handlers, { applyWorkflowChange });
  registerInlineTestRunHandlers(handlers);
  registerInlineCopyHandlers(handlers);

  return handlers;
}

// ============================================================================
// Hook Implementation
// ============================================================================

/**
 * Hook to route messages from the extension into dashboard state.
 *
 * All message handlers are centralized in createMessageHandlers() function.
 * Outbound messages are sent through `messaging/sendMessage`.
 *
 * Usage:
 * ```tsx
 * function App() {
 *   useInboundMessageRouter();
 * }
 * ```
 */
export function useInboundMessageRouter(): void {
  // Create handlers once (stable reference)
  const handlers = useMemo(() => createMessageHandlers(), []);

  // Set up message listener
  useEffect(() => {
    // Routes one ordinary message. Batching, burst coalescing, and
    // request-scoped replies (WINDOW_LISTENER_REPLY_TYPES) are handled by the
    // dispatcher before a message reaches this function.
    const routeMessage = (message: BatchedDashboardMessage) => {
      notePanelMessage(message);
      if (message?.type === MESSAGE_TYPES.WORKSPACE_FILE_CHANGED) {
        window.dispatchEvent(
          new CustomEvent(HOSTED_WORKSPACE_FILE_CHANGED_EVENT, {
            detail: message,
          })
        );
        return;
      }
      const view = useUiStore.getState();
      // Definition/output sink messages still carry an in-memory instance id
      // rather than a run ref, so they cannot safely update a different
      // historical run. Terminal transport is execution-owned, however, and
      // must remain usable while the editor browses history.
      if (
        message.workflowId &&
        isDisplayingNonExecutingRun(view) &&
        message.type !== MESSAGE_TYPES.RUN_VIEW_LOADED &&
        !RUN_VIEW_INDEPENDENT_MESSAGE_TYPES.has(message.type)
      ) {
        return;
      }
      // While inline frames are open the client is still bound to the
      // parent's instance; its pushes must not overwrite the projection.
      if (!deliversWhileInlineProjectionOpen(message)) {
        return;
      }
      const handler = handlers[message.type];

      if (handler) {
        handler(message);
      } else {
        WebviewLog.warn(
          `[MessageHandler] Unknown message type: ${message.type}`
        );
      }
    };

    const dispatcher = createInboundMessageDispatcher(routeMessage);
    window.addEventListener("message", dispatcher.handleEvent);
    // Replay what arrived before this listener existed (see panelInboundBuffer).
    // Each is isolated like a live dispatch, so one failing handler cannot
    // drop the rest of the startup messages.
    for (const event of drainPanelInboundBuffer()) {
      dispatcher.dispatchIsolated(event.data);
    }
    return () => {
      window.removeEventListener("message", dispatcher.handleEvent);
      dispatcher.dispose();
    };
  }, [handlers]);
}
