import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
} from "@root/types/ServerUpdateTypes";
import { getStepOutputText } from "../../../../utils/StepOutputText";
import { StepOutputTextMode } from "../../../../types/DashboardConstants";
/**
 * Tests for useInboundMessageRouter — the single entry point for all messages
 * from the VS Code extension into the webview.
 *
 * Strategy: dispatch real window MessageEvents, assert store state mutations.
 * Each test resets all stores to a clean state so tests are independent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import { getExecutionRuntime } from "@root/types/CtrlYokeTypes";
import {
  NOTIFICATION_SEVERITY,
  OUTPUT_TABS,
  SEARCH_HISTORY_ERROR_CODES,
  THEME_KINDS,
  THEME_KIND_CSS_VAR,
  TEMPLATE_VARIABLE_DEFAULT_SOURCES,
  VSCODE_THEME_BODY_CLASSES,
  WINDOW_LISTENER_REPLY_TYPES,
  INLINE_FRAME_MODES,
} from "@root/types/DashboardConstants";

const { handleCompletionNotificationEventMock } = vi.hoisted(() => ({
  handleCompletionNotificationEventMock: vi.fn(),
}));

const { webviewWarnMock } = vi.hoisted(() => ({
  webviewWarnMock: vi.fn(),
}));

vi.mock("@utils/browserNotifications", () => ({
  getNotificationSeverityColor: (severity: string) =>
    severity === NOTIFICATION_SEVERITY.ERROR
      ? "error"
      : severity === NOTIFICATION_SEVERITY.WARNING
        ? "warning"
        : "info",
  handleCompletionNotificationEvent: handleCompletionNotificationEventMock,
}));

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: webviewWarnMock,
    error: vi.fn(),
  },
}));

import {
  createMessageHandlers,
  useInboundMessageRouter,
} from "@messaging/inboundMessageRouter";
import { captureAndSendThemeVars } from "@messaging/sendMessage";
import * as reconnectWatchdog from "@messaging/reconnectWatchdog";
import {
  drainPanelInboundBuffer,
  startPanelInboundBuffer,
} from "@messaging/panelInboundBuffer";
import { useWorkflowStore } from "@store/workflowStore";
import { useSettingsStore } from "@store/settingsStore";
import { getOutputFilterEntry, useUiStore } from "@store/uiStore";
import { captureCurrentNewStepDraft, useEditorStore } from "@store/editorStore";
import { useTerminalStore } from "@store/terminalStore";
import { useWorkspaceStatsStore } from "@store/workspaceStatsStore";
import { useHarnessCapabilityStore } from "@store/harnessCapabilityStore";
import { useHistoryTrashStore } from "@store/historyTrashStore";
import { useMcpManagerStore } from "@store/mcpManagerStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useWorkspaceSnapshotContent } from "@hooks/useWorkspaceSnapshotContent";
import { PASTING_IMAGE_PLACEHOLDER } from "@root/types/DashboardConstants";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";
import { getWorkflowDefinitionMutation } from "@utils/workflowMutation";
import {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  PROMPT_EDITOR_INSERT_MODES,
  STEP_STATUS,
  SESSION_KINDS,
  TERMINAL_SESSION_STATUS,
  TERMINAL_END_REASONS,
  OUTPUT_HISTORY_KINDS,
  FINAL_STEP_PHASES,
  EDITOR_TARGET_KINDS,
} from "@/types/messages";
import type { PromptStep } from "@/types/messages";
import {
  EXECUTION_MODES,
  EXECUTION_PHASES,
  HEADLESS_STEER_DELIVERIES,
  HARNESS_IDS,
  SCRIPT_OUTPUT_SOURCES,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import {
  HISTORY_TRASH_ENTRY_KINDS,
  RUN_UNAVAILABLE_NOTICES,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_ACTION_FAILURE_REASONS,
} from "@root/types/DashboardConstants";
import { workflowViewAddressKey } from "@utils/viewAddress";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function dispatch(type: string, payload: Record<string, unknown> = {}) {
  const workingFile = payload.workingFile;
  if (
    type === MESSAGE_TYPES.RUN_VIEW_LOADED &&
    payload.workflowName === undefined &&
    typeof workingFile === "object" &&
    workingFile !== null &&
    "workflowName" in workingFile &&
    typeof workingFile.workflowName === "string"
  ) {
    payload = { ...payload, workflowName: workingFile.workflowName };
  }
  window.dispatchEvent(
    new MessageEvent("message", { data: { type, ...payload } })
  );
}

function makePrompt(
  prompt: string,
  overrides: Partial<PromptStep> = {}
): PromptStep {
  return { prompt, ...overrides };
}

// ---------------------------------------------------------------------------
// Reset all stores before each test
// ---------------------------------------------------------------------------

beforeEach(() => {
  useWorkflowStore.getState().clearHeadlessApprovals();
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    displayedViewAddress: null,
    appliedViewAddress: null,
    appliedDefinitionRevision: null,
    executionRunRef: null,
    pendingRunViewRequestId: null,
    retiredRunViewRequestId: null,
    inlineFrames: [],
  });
  useEditorStore.getState().resetEditor();
  useTerminalStore.setState({
    sessions: {},
    activeSessionIds: {},
    headlessControlTargets: {},
  });
  useWorkspaceStatsStore.setState({ snapshot: undefined });
  useHarnessCapabilityStore.getState().resetCapabilitySnapshot();
  handleCompletionNotificationEventMock.mockReset();
  webviewWarnMock.mockReset();
  sessionStorage.clear();
  window.__ctrlyokeServerVersion = "1.0.0";
  window.__cyReload = undefined;
  vi.useRealTimers();
  // Reset reconnect watchdog per-page-load flag so tests are independent.
  reconnectWatchdog.clearFreshPageReadySent();
});

describe("WORKSPACE_STATS_UPDATED", () => {
  it("stores the workspace snapshot separately from harness usage", () => {
    const snapshot = {
      updatedAt: 1,
      workflowCount: 1,
      runCount: 1,
      outcomes: { completed: 1, stopped: 0, error: 0 },
      totalActiveExecutionMs: 1000,
      wallClockDurationRunCount: 0,
      skippedRunCount: 0,
      totals: {
        input: 1,
        output: 2,
        total: 3,
        attemptCount: 1,
        reportedAttemptCount: 1,
      },
      byHarness: {},
      backfill: { state: "complete", scanned: 1, total: 1 },
    } as any;

    createMessageHandlers(false)[MESSAGE_TYPES.WORKSPACE_STATS_UPDATED]({
      snapshot,
    });

    expect(useWorkspaceStatsStore.getState().snapshot).toBe(snapshot);
  });
});

describe("WORKFLOW_PROPERTIES_UPDATE conditions", () => {
  it("stores the workflow's condition presets alongside its other properties", () => {
    const conditions = {
      committed: { usedAs: "endCondition", script: "git status --porcelain" },
    };

    createMessageHandlers(false)[MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE]({
      workflowProperties: {
        harness: "codex-cli",
        conditions,
        worktreePresets: { lane: { mode: "managed" } },
      },
    } as never);

    const properties = useSettingsStore.getState().workflowProperties;
    expect(properties.conditions).toEqual(conditions);
    expect(properties.worktreePresets).toEqual({ lane: { mode: "managed" } });
    expect(properties.harness).toBe("codex-cli");
  });

  it("drops the presets when a later payload has none", () => {
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { gate: { usedAs: "endCondition", script: "exit 0" } },
      worktreePresets: { lane: { mode: "managed" } },
    });

    createMessageHandlers(false)[MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE]({
      workflowProperties: { harness: "codex-cli" },
    } as never);

    expect(
      useSettingsStore.getState().workflowProperties.conditions
    ).toBeUndefined();
    expect(
      useSettingsStore.getState().workflowProperties.worktreePresets
    ).toBeUndefined();
  });
});

describe("SUB_WORKFLOW_STEP_FILE_SELECTED", () => {
  const handle = (path: unknown, targetKey: string = "newPrompt") =>
    createMessageHandlers(false)[MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED](
      { path, targetKey } as never
    );

  it("fills the Workflow-mode file field with the picked reference", () => {
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    handle("workflows/verify.ctrlyoke.yaml");
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/verify.ctrlyoke.yaml"
    );
  });

  it("drops a pick that lands after the editor left Workflow mode", () => {
    handle("workflows/verify.ctrlyoke.yaml");
    expect(useEditorStore.getState().subWorkflowPath).toBe("");
  });

  it("lands a pick only on the target it was asked for", () => {
    const fileStep = (workflow: string) => ({
      type: STEP_TYPES.WORKFLOW,
      workflow,
    });
    useEditorStore
      .getState()
      .enterEditMode(1, fileStep("workflows/one.ctrlyoke.yaml"));
    // Asked for step 2; the user has since selected step 1, another file step.
    handle("workflows/picked.ctrlyoke.yaml", "queue:2");
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/one.ctrlyoke.yaml"
    );

    handle("workflows/picked.ctrlyoke.yaml", "queue:1");
    expect(useEditorStore.getState().subWorkflowPath).toBe(
      "workflows/picked.ctrlyoke.yaml"
    );
  });

  it("drops a reply that names no target", () => {
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    createMessageHandlers(false)[MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED](
      { path: "workflows/verify.ctrlyoke.yaml" } as never
    );
    expect(useEditorStore.getState().subWorkflowPath).toBe("");
  });

  it("drops a picker reply from an older run with the same step ID", () => {
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    const oldAddress = {
      kind: "run",
      workflowKey: "workflow",
      runRef: "run-old",
    };
    const newAddress = { ...oldAddress, runRef: "run-new" };
    useUiStore.setState({ appliedViewAddress: newAddress as never });
    handle("workflows/old.yaml", JSON.stringify([oldAddress, "newPrompt"]));
    expect(useEditorStore.getState().subWorkflowPath).toBe("");
  });

  it("never turns an inline workflow step into a file reference", () => {
    useEditorStore.getState().enterEditMode(0, {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "Inline lane" },
    });
    handle("workflows/verify.ctrlyoke.yaml", "queue:0");
    expect(useEditorStore.getState().subWorkflowPath).toBe("");
  });
});

describe("WORKFLOW_UNLOADED new-step draft", () => {
  it("persists and restores script fields and disabled state", () => {
    const vscodeState: { current: Record<string, unknown> | null } = {
      current: null,
    };
    const vscodeApi = {
      postMessage: vi.fn(),
      getState: () => vscodeState.current,
      setState: (state: Record<string, unknown>) => {
        vscodeState.current = state;
      },
    };
    window.vscodeApi = vscodeApi;
    expect(getVsCodeApi()).toBe(vscodeApi);

    renderHook(() => useInboundMessageRouter());
    useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT);
    useEditorStore.getState().setStepEnabled(false);
    useEditorStore.getState().setScriptCommand("npm test");
    useEditorStore.getState().setScriptTimeoutSec(125);
    useEditorStore.getState().setScriptOnPass("continue");
    useEditorStore.getState().setScriptOnFail("stopWorkflow");
    useEditorStore.getState().setScriptCompareSource("stdout");
    useEditorStore.getState().setScriptOperator("eq");
    useEditorStore.getState().setScriptExpected("passed");
    useEditorStore.getState().setScriptIgnoreCase(true);
    useEditorStore.getState().setScriptEnv({ CI: "true" });
    useEditorStore.getState().setScriptExecutionMode(EXECUTION_MODES.HEADLESS);
    useEditorStore.getState().setScriptShell("pwsh");

    act(() => dispatch(MESSAGE_TYPES.WORKFLOW_UNLOADED));

    expect(vscodeState.current?.editorState).toMatchObject({
      stepType: STEP_TYPES.SCRIPT,
      scriptCommand: "npm test",
      stepEnabled: false,
    });

    expect(useEditorStore.getState().stepType).toBe(STEP_TYPES.SCRIPT);
    useEditorStore.getState().resetEditor();
    expect(useEditorStore.getState().restoreFromVsCodeState(vscodeApi)).toBe(
      true
    );

    const editor = useEditorStore.getState();
    expect(editor.stepType).toBe(STEP_TYPES.SCRIPT);
    expect(editor.stepEnabled).toBe(false);
    expect(editor.scriptCommand).toBe("npm test");
    expect(editor.scriptTimeoutSec).toBe(125);
    expect(editor.scriptOnPass).toBe("continue");
    expect(editor.scriptOnFail).toBe("stopWorkflow");
    expect(editor.scriptCompareSource).toBe("stdout");
    expect(editor.scriptOperator).toBe("eq");
    expect(editor.scriptExpected).toBe("passed");
    expect(editor.scriptIgnoreCase).toBe(true);
    expect(editor.scriptEnv).toEqual({ CI: "true" });
    expect(editor.scriptExecutionMode).toBe(EXECUTION_MODES.HEADLESS);
    expect(editor.scriptShell).toBe("pwsh");
  });
});

describe("HARNESS_CAPABILITY_SNAPSHOT", () => {
  it("uses the same snapshot seam for hosted panel and standalone delivery", () => {
    const snapshot = {
      schemaVersion: 1,
      enabledDomains: ["hooks"],
      harnesses: {},
    } as any;

    for (const standalone of [false, true]) {
      useHarnessCapabilityStore.getState().resetCapabilitySnapshot();
      createMessageHandlers(standalone)[
        MESSAGE_TYPES.HARNESS_CAPABILITY_SNAPSHOT
      ]({ data: { snapshot } } as any);
      expect(useHarnessCapabilityStore.getState().capabilitySnapshot).toBe(
        snapshot
      );
    }
  });
});

// ---------------------------------------------------------------------------
// FILE_SELECTED — bootstraps the UI with a new workflow
// ---------------------------------------------------------------------------

describe("FILE_SELECTED", () => {
  it("loads the workflow into workflowStore", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "test.ctrlyoke.yaml",
        workflowName: "My Workflow",
        steps: [makePrompt("Step 1"), makePrompt("Step 2")],
      });
    });

    const wf = useWorkflowStore.getState();
    expect(wf.fileName).toBe("test.ctrlyoke.yaml");
    expect(wf.workflowName).toBe("My Workflow");
    expect(wf.steps).toHaveLength(2);
    expect((wf.steps[0] as any).prompt).toBe("Step 1");
  });

  it("marks settingsStore.workflowLoaded = true", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "test.ctrlyoke.yaml",
        steps: [makePrompt("Step 1")],
      });
    });

    expect(useSettingsStore.getState().workflowLoaded).toBe(true);
  });

  it("marks editorStore.hasActiveQueue = true", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "test.ctrlyoke.yaml",
        steps: [makePrompt("Step 1")],
      });
    });

    expect(useEditorStore.getState().hasActiveQueue).toBe(true);
  });

  it("clears history view when a new workflow is loaded", () => {
    // Prime history state
    useUiStore.getState().setHistoryView();

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "new.ctrlyoke.yaml",
        steps: [makePrompt("Step 1")],
      });
    });

    expect(useUiStore.getState().isViewingHistory).toBe(false);
  });

  it("clears the displayed address and run directory together", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "old-workflow" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "old-run" as never,
      },
      displayedRunDirectory: "/runs/old-workflow/old-run",
    });
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "new-workflow.ctrlyoke.json",
        steps: [makePrompt("New workflow step")],
      });
    });

    expect(useUiStore.getState().displayedViewAddress).toBeNull();
    expect(useUiStore.getState().displayedRunDirectory).toBeNull();
  });

  it("does not attach the previous lineage's runs to a new workflow identity", () => {
    const previousWorkflowKey = "previous-workflow" as never;
    const previousRunRef = "run-previous-2" as never;
    useUiStore.getState().setDisplayedRunView(
      {
        workflowKey: previousWorkflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: previousRunRef,
      },
      [
        {
          workflowKey: previousWorkflowKey,
          runRef: previousRunRef,
          runDirectory: "/runs/previous/run-2",
          runId: 2,
          startedAt: 200,
          executionState: EXECUTION_STATES.RUNNING,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey: previousWorkflowKey,
          runRef: "run-previous-1" as never,
          runDirectory: "/runs/previous/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
      previousRunRef,
      { definitionRevision: 1, descriptorRevision: 2 },
      { fromStepIndex: 0, baseDefinitionRevision: 1 }
    );

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "new-workflow.ctrlyoke.json",
        steps: [makePrompt("New workflow step")],
      });
      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address: {
          workflowKey: "new-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        definitionRevision: 1,
        descriptorRevision: 1,
      });
    });

    const ui = useUiStore.getState();
    expect(ui.displayedViewAddress).toEqual({
      workflowKey: "new-workflow",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    expect(ui.runSummaries).toEqual([]);
    expect(ui.executionRunRef).toBeNull();
    expect(ui.pendingRewind).toBeNull();
  });

  it("loads workflow properties included with the file selection payload", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "test.ctrlyoke.yaml",
        steps: [makePrompt("Step 1")],
        workflowProperties: {
          harness: "claude-cli",
          model: "claude-haiku-4.5",
          preCondition: { script: "check.sh", operator: "isEmpty" },
        },
      });
    });

    const props = useSettingsStore.getState().workflowProperties;
    expect(props.harness).toBe("claude-cli");
    expect(props.model).toBe("claude-haiku-4.5");
    expect(props.preCondition).toEqual({
      script: "check.sh",
      operator: "isEmpty",
    });
  });

  it("does not route a history search through a mutable run index", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();
    useUiStore.getState().setPendingHistorySearchNavigation({
      address: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-20T10-30-00-000Z" as never,
      },
      findQuery: "needle",
      target: { kind: "queue", stepIndex: 0 },
    });

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "history.ctrlyoke.yaml",
        steps: [makePrompt("Step 1")],
      });
    });

    expect(postMessageMock).not.toHaveBeenCalled();
  });

  it("clears cached edit drafts for the previous workflow while preserving the new-prompt draft", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      const editor = useEditorStore.getState();
      editor.setPromptText("Unsaved new prompt draft");
      editor.enterEditMode(0, makePrompt("Workflow A Step 1"));
      editor.setPromptText("Workflow A unsaved edit");
      editor.deselect();
    });

    expect(useEditorStore.getState().pendingEdits["queue:0"]).toBeDefined();
    expect(useEditorStore.getState().promptText).toBe(
      "Unsaved new prompt draft"
    );

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "workflow-b.ctrlyoke.yaml",
        steps: [makePrompt("Workflow B Step 1")],
      });
    });

    const editor = useEditorStore.getState();
    expect(editor.pendingEdits).toEqual({});
    expect(editor.promptText).toBe("Unsaved new prompt draft");

    act(() => {
      editor.enterEditMode(0, makePrompt("Workflow B Step 1"));
    });

    expect(useEditorStore.getState().promptText).toBe("Workflow B Step 1");
  });

  it("leaves an open step preset for the new-prompt draft, as it does a queue step", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      const editor = useEditorStore.getState();
      editor.setPromptText("Unsaved new prompt draft");
      editor.openPresetEditor("workflow", "fix-tests", {
        step: { prompt: "Preset text" },
      });
      editor.setPromptText("Unsaved preset edit");
    });
    expect(useEditorStore.getState().selectionTarget.kind).toBe(
      EDITOR_TARGET_KINDS.PRESET
    );

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "workflow-b.ctrlyoke.yaml",
        steps: [makePrompt("Workflow B Step 1")],
      });
    });

    const editor = useEditorStore.getState();
    expect(editor.selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.NEW_PROMPT);
    expect(editor.originalPreset).toBeNull();
    expect(editor.promptText).toBe("Unsaved new prompt draft");
    // The other workflow's preset edit is not kept for a workflow that may
    // hold a preset of the same name.
    expect(editor.pendingEdits).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// SESSION_RESTORED — restores workflow state and workflow-level properties
// ---------------------------------------------------------------------------

describe("SESSION_RESTORED", () => {
  it.each([3, 4])(
    "applies a replay snapshot at an equal-or-higher definition revision (%s)",
    (definitionRevision) => {
      renderHook(() => useInboundMessageRouter());
      const address = {
        workflowKey: "wf-session-replay" as never,
        kind: "run" as const,
        runRef: "run-session-replay" as never,
      };
      useUiStore.setState({
        displayedViewAddress: address,
        appliedViewAddress: address,
        displayedDefinitionRevision: 3,
        appliedDefinitionRevision: 3,
      });
      useWorkflowStore.setState({ steps: [makePrompt("old step")] });

      act(() => {
        dispatch(MESSAGE_TYPES.SESSION_RESTORED, {
          fileName: "replayed.ctrlyoke.yaml",
          steps: [makePrompt("replayed step")],
          results: [],
          executionState: EXECUTION_STATES.RUNNING,
          currentIndex: 0,
          definitionRevision,
        });
      });

      expect(
        useWorkflowStore
          .getState()
          .steps.map((step) => ("prompt" in step ? step.prompt : undefined))
      ).toEqual(["replayed step"]);
      expect(useUiStore.getState().appliedDefinitionRevision).toBe(
        definitionRevision
      );
    }
  );

  it("does not let a lower-revision replay replace newer steps or disarm the guard", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-session-replay" as never,
      kind: "run" as const,
      runRef: "run-session-replay" as never,
    };
    useUiStore.setState({
      displayedViewAddress: address,
      appliedViewAddress: address,
      displayedDefinitionRevision: 3,
      appliedDefinitionRevision: 3,
    });
    const currentSteps = [makePrompt("newer step")];
    useWorkflowStore.setState({ steps: currentSteps });

    act(() => {
      dispatch(MESSAGE_TYPES.SESSION_RESTORED, {
        fileName: "replayed.ctrlyoke.yaml",
        steps: [makePrompt("stale step"), makePrompt("also stale")],
        results: [],
        executionState: EXECUTION_STATES.RUNNING,
        currentIndex: 0,
        definitionRevision: 2,
      });
    });

    expect(useWorkflowStore.getState().steps).toBe(currentSteps);
    expect(useUiStore.getState().appliedDefinitionRevision).toBe(3);
  });

  it("applies a revisionless session replace even when it looks regressive", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-being-left" as never,
      kind: "run" as const,
      runRef: "run-being-left" as never,
    };
    useUiStore.setState({
      displayedViewAddress: address,
      appliedViewAddress: address,
      displayedDefinitionRevision: 5,
      appliedDefinitionRevision: 5,
    });
    useWorkflowStore.setState({
      steps: [makePrompt("a"), makePrompt("b"), makePrompt("c")],
    });

    // PromptFileLoader's restore branch replaces the displayed workflow with a
    // different one and deliberately sends no definitionRevision. Its revision
    // and step count are unrelated to the workflow being navigated away from,
    // so the regressive-snapshot guard must not apply and the stale view
    // address must be cleared.
    act(() => {
      dispatch(MESSAGE_TYPES.SESSION_RESTORED, {
        fileName: "other-workflow.ctrlyoke.yaml",
        steps: [makePrompt("other workflow step")],
        results: [],
        executionState: EXECUTION_STATES.IDLE,
        currentIndex: 0,
      });
    });

    expect(
      useWorkflowStore
        .getState()
        .steps.map((step) => ("prompt" in step ? step.prompt : undefined))
    ).toEqual(["other workflow step"]);
    expect(useUiStore.getState().appliedViewAddress).toBeNull();
    expect(useUiStore.getState().appliedDefinitionRevision).toBeNull();
  });

  it("loads workflow properties included with the restored session payload", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.SESSION_RESTORED, {
        fileName: "test.ctrlyoke.yaml",
        steps: [makePrompt("Step 1")],
        results: [],
        executionState: EXECUTION_STATES.IDLE,
        currentIndex: 0,
        workflowProperties: {
          harness: "copilot-cli",
          model: "claude-sonnet-4.5",
          toolPermissions: {
            mode: "custom",
            allowedTools: ["read_file"],
            deniedTools: ["execute_command"],
          },
        },
      });
    });

    const props = useSettingsStore.getState().workflowProperties;
    expect(props.harness).toBe("copilot-cli");
    expect(props.model).toBe("claude-sonnet-4.5");
    expect(props.toolPermissions).toEqual({
      mode: "custom",
      allowedTools: ["read_file"],
      deniedTools: ["execute_command"],
    });
  });

  it("clears the system-generated lockdown when restoring a new workflow", () => {
    useUiStore.setState({ viewedLineageIsSystemGenerated: true });
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.SESSION_RESTORED, {
        fileName: "new-workflow.ctrlyoke.yaml",
        workflowName: "New Workflow",
        steps: [],
        results: [],
        executionState: EXECUTION_STATES.IDLE,
        currentIndex: 0,
        workflowProperties: {},
      });
    });

    expect(useUiStore.getState().viewedLineageIsSystemGenerated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// INIT — initial state from extension on webview open
// ---------------------------------------------------------------------------

describe("INIT", () => {
  it("stores the host capabilities advertised by INIT", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.INIT, {
        data: { hostCapabilities: ["revealInOs", "reloadHost"] },
      });
    });

    expect(useUiStore.getState().hostCapabilities).toEqual([
      "revealInOs",
      "reloadHost",
    ]);
  });

  it("loads workflow when prompts are provided", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.INIT, {
        data: {
          fileName: "init.ctrlyoke.yaml",
          workflowName: "Init Workflow",
          steps: [makePrompt("Init Step")],
          executionState: EXECUTION_STATES.IDLE,
        },
      });
    });

    expect(useWorkflowStore.getState().fileName).toBe("init.ctrlyoke.yaml");
    expect(useWorkflowStore.getState().steps).toHaveLength(1);
  });

  it("updates global settings", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.INIT, {
        data: {
          globalSettings: {
            harness: "claude-cli",
            model: "claude-opus-4",
            harnessDefaultModels: {},
            harnessDefaultAdditionalArgs: {},
            agent: "",
            skills: [],
            executionMode: "headless",
            resumeSession: false,
            mcpServers: [],
            hooks: [],
            autoFocusOutputOnExecution: true,
            respectGitignore: true,
            confirmDeleteOperations: true,
            confirmResetOperations: true,
            confirmContinuationDiscardOperations: true,
            priorContext: "none",
          },
        },
      });
    });

    expect(useSettingsStore.getState().globalSettings.harness).toBe(
      "claude-cli"
    );
  });
});

// ---------------------------------------------------------------------------
// OPEN_NEW_WORKFLOW_MODAL
// ---------------------------------------------------------------------------

describe("OPEN_NEW_WORKFLOW_MODAL", () => {
  it("opens the custom-template form when requested by the command", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.OPEN_NEW_WORKFLOW_MODAL, {
        templates: [
          {
            id: "blank",
            name: "Blank",
            description: "",
            isBuiltIn: true,
          },
        ],
        defaultTemplateId: "blank",
        defaultTemplateSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE,
        openCreateTemplateForm: true,
      });
    });

    expect(useUiStore.getState().newWorkflowModalOpen).toBe(true);
    expect(useUiStore.getState().openCreateTemplateForm).toBe(true);
    expect(useUiStore.getState().defaultTemplateSource).toBe(
      TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE
    );
  });
});

describe("TEMPLATE_CATALOG_LOADED", () => {
  it("stores the catalog without opening the new workflow modal", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TEMPLATE_CATALOG_LOADED, {
        templates: [
          {
            id: "sample",
            name: "Sample",
            description: "",
            isBuiltIn: true,
            variables: [{ name: "topic", type: "text", authoredDefault: "" }],
          },
        ],
      });
    });

    expect(useUiStore.getState().templateCatalog).toHaveLength(1);
    expect(useUiStore.getState().templateCatalog[0].id).toBe("sample");
    expect(useUiStore.getState().newWorkflowModalOpen).toBe(false);
  });
});

describe("DEFAULT_TEMPLATE_SET", () => {
  it("stores the effective template id and source after a scoped clear", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.DEFAULT_TEMPLATE_SET, {
        templateId: "selected-template",
        defaultTemplateId: "inherited-template",
        defaultTemplateSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.USER,
        scope: "workspace",
      });
    });

    expect(useUiStore.getState().defaultTemplateId).toBe("inherited-template");
    expect(useUiStore.getState().defaultTemplateSource).toBe(
      TEMPLATE_VARIABLE_DEFAULT_SOURCES.USER
    );
    expect(useUiStore.getState().defaultTemplateConfirmedId).toBe(
      "inherited-template"
    );
    expect(useUiStore.getState().lastSavedTemplateScope).toBe("workspace");
  });
});

describe("TEMPLATE_VARIABLE_DEFAULTS_SET", () => {
  it("replaces the template catalog and records the successful save scope", () => {
    renderHook(() => useInboundMessageRouter());
    const refreshedTemplate = {
      id: "saved-template",
      name: "Saved template",
      description: "",
      isBuiltIn: true,
      variables: [
        {
          name: "path",
          type: "text" as const,
          default: "saved-value",
          defaultSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.WORKSPACE,
        },
      ],
    };
    useUiStore.setState({
      templates: [{ ...refreshedTemplate, variables: [] }],
      currentTemplate: { ...refreshedTemplate, variables: [] },
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TEMPLATE_VARIABLE_DEFAULTS_SET, {
        templates: [refreshedTemplate],
        templateId: "saved-template",
        variableNames: ["path"],
        scope: "workspace",
      });
    });

    expect(useUiStore.getState().templates).toEqual([refreshedTemplate]);
    expect(useUiStore.getState().currentTemplate).toEqual(refreshedTemplate);
    expect(useUiStore.getState().templateVariableDefaultsSaved).toEqual({
      templateId: "saved-template",
      variableNames: ["path"],
      scope: "workspace",
    });
    expect(useUiStore.getState().lastSavedTemplateScope).toBe("workspace");
  });
});

// ---------------------------------------------------------------------------
// Restart / reconnect lifecycle
// ---------------------------------------------------------------------------

describe("restart lifecycle", () => {
  it("clears headless targets before reconnecting", () => {
    renderHook(() => useInboundMessageRouter());
    useTerminalStore.getState().updateHeadlessControlTarget({
      type: MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED,
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex: 0,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      steerDelivery: HEADLESS_STEER_DELIVERIES.INJECT,
      isOpen: true,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.RECONNECT);
    });

    expect(useTerminalStore.getState().headlessControlTargets).toEqual({});
  });

  it("clears pending approvals on reconnect and accepts the READY replay", () => {
    renderHook(() => useInboundMessageRouter());
    const approval = {
      type: MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED,
      approvalId: "approval-1",
      requestId: "request-1",
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex: 0,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      toolName: "shell",
      inputSummary: "npm test",
      deadline: Date.now() + 60_000,
      isPending: true,
    } as const;
    useWorkflowStore.getState().updateHeadlessApprovalRequest(approval);

    act(() => {
      dispatch(MESSAGE_TYPES.RECONNECT);
    });

    expect(useWorkflowStore.getState().headlessApprovalsByWorkflow).toEqual({});

    act(() => {
      dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "panel" });
      dispatch(MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED, approval);
    });

    expect(
      useWorkflowStore.getState().headlessApprovalsByWorkflow["workflow-1"][0]
    ).toEqual([approval]);
  });

  it("schedules a handshake retry after DEV_RESTARTING", () => {
    vi.useFakeTimers();
    const retrySpy = vi
      .spyOn(reconnectWatchdog.reconnectWatchdogHooks, "retryHandshake")
      .mockImplementation(() => undefined);

    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setMyClientId("panel");

    act(() => {
      dispatch(MESSAGE_TYPES.DEV_RESTARTING);
    });

    expect(useUiStore.getState().devRestarting).toBe(true);
    expect(useUiStore.getState().startupReady).toBe(false);
    expect(useUiStore.getState().myClientId).toBe("");

    act(() => {
      vi.advanceTimersByTime(1600);
    });

    expect(retrySpy).toHaveBeenCalledTimes(1);
    retrySpy.mockRestore();
  });

  it("cancels the handshake retry once CLIENT_ID_ASSIGNED arrives", () => {
    vi.useFakeTimers();
    const retrySpy = vi
      .spyOn(reconnectWatchdog.reconnectWatchdogHooks, "retryHandshake")
      .mockImplementation(() => undefined);

    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setMyClientId("panel");

    act(() => {
      dispatch(MESSAGE_TYPES.RECONNECT);
      dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "panel" });
      vi.advanceTimersByTime(1600);
    });

    expect(useUiStore.getState().myClientId).toBe("panel");
    expect(retrySpy).not.toHaveBeenCalled();
    retrySpy.mockRestore();
  });

  it("does not schedule a handshake retry for reloadWindow", () => {
    vi.useFakeTimers();
    const retrySpy = vi
      .spyOn(reconnectWatchdog.reconnectWatchdogHooks, "retryHandshake")
      .mockImplementation(() => undefined);

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.DEV_RESTARTING, {
        command: "workbench.action.reloadWindow",
      });
      vi.advanceTimersByTime(1600);
    });

    expect(retrySpy).not.toHaveBeenCalled();
    retrySpy.mockRestore();
  });

  it("does not schedule watchdog on RECONNECT when fresh page already sent READY", () => {
    vi.useFakeTimers();
    const retrySpy = vi
      .spyOn(reconnectWatchdog.reconnectWatchdogHooks, "retryHandshake")
      .mockImplementation(() => undefined);

    // Simulate BootstrapApp having sent READY on this fresh page load.
    reconnectWatchdog.markFreshPageReadySent();

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.RECONNECT);
      vi.advanceTimersByTime(1600);
    });

    expect(retrySpy).not.toHaveBeenCalled();
    retrySpy.mockRestore();
  });

  it("schedules watchdog on RECONNECT in retained context (CLIENT_ID_ASSIGNED previously received)", () => {
    vi.useFakeTimers();
    const retrySpy = vi
      .spyOn(reconnectWatchdog.reconnectWatchdogHooks, "retryHandshake")
      .mockImplementation(() => undefined);

    // Simulate retained context: freshPageReadySent was cleared when
    // CLIENT_ID_ASSIGNED arrived in the previous session.
    // clearFreshPageReadySent() is called in beforeEach, so the default state
    // is already false — no extra setup needed.

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.RECONNECT);
      vi.advanceTimersByTime(1600);
    });

    expect(retrySpy).toHaveBeenCalledOnce();
    retrySpy.mockRestore();
  });

  it("clears freshPageReadySent flag when CLIENT_ID_ASSIGNED arrives", () => {
    renderHook(() => useInboundMessageRouter());

    // Simulate fresh page having sent READY.
    reconnectWatchdog.markFreshPageReadySent();

    act(() => {
      dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "panel" });
    });

    // After CLIENT_ID_ASSIGNED, the flag should be cleared so the next
    // extension host restart (retained context) can arm the watchdog again.
    vi.useFakeTimers();
    const retrySpy = vi
      .spyOn(reconnectWatchdog.reconnectWatchdogHooks, "retryHandshake")
      .mockImplementation(() => undefined);

    act(() => {
      dispatch(MESSAGE_TYPES.RECONNECT);
      vi.advanceTimersByTime(1600);
    });

    expect(retrySpy).toHaveBeenCalledOnce();
    retrySpy.mockRestore();
  });
});

describe("panel inbound buffer", () => {
  // BootstrapApp's early READY can be answered before App has mounted this
  // hook. The extension discards App's own READY as an in-page duplicate, so
  // anything not buffered here is never re-sent.
  it("replays CLIENT_ID_ASSIGNED that arrived before the listener attached", () => {
    window.__ctrlyokePanelHandshakeDone = false;
    startPanelInboundBuffer();

    dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "panel" });
    expect(useUiStore.getState().myClientId).toBe("");

    renderHook(() => useInboundMessageRouter());

    expect(useUiStore.getState().myClientId).toBe("panel");
    expect(window.__ctrlyokePanelHandshakeDone).toBe(true);
  });

  it("replays buffered messages in arrival order and only once", () => {
    startPanelInboundBuffer();
    dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "first" });
    dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "second" });

    const { rerender, unmount } = renderHook(() => useInboundMessageRouter());
    expect(useUiStore.getState().myClientId).toBe("second");

    useUiStore.getState().setMyClientId("live");
    rerender();
    unmount();
    renderHook(() => useInboundMessageRouter());

    expect(useUiStore.getState().myClientId).toBe("live");
    expect(drainPanelInboundBuffer()).toEqual([]);
  });
});

describe("WORKFLOW_LOADED", () => {
  // On a cold start the panel READY path emits WORKFLOW_LOADED as soon as the
  // persisted view is hydrated — on a slow workspace that is many seconds before
  // initialize() completes and the deferred auto-load runs. Lifting the overlay
  // there handed the user an interactive dashboard mid-startup, and a workflow
  // created or switched to in that window was overwritten by the arriving
  // auto-load. Only STARTUP_COMPLETE may dismiss the overlay.
  it("enables the editing UI without dismissing the startup overlay", () => {
    useUiStore.setState({ startupReady: false });
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_LOADED);
    });

    expect(useSettingsStore.getState().workflowLoaded).toBe(true);
    expect(useEditorStore.getState().hasActiveQueue).toBe(true);
    expect(useUiStore.getState().startupReady).toBe(false);
  });

  it("leaves the overlay dismissed when startup already completed", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
      dispatch(MESSAGE_TYPES.WORKFLOW_LOADED);
    });

    expect(useUiStore.getState().startupReady).toBe(true);
  });
});

describe("STARTUP_COMPLETE", () => {
  it("dismisses the startup overlay", () => {
    // resetUi() leaves startupReady alone, so clear it explicitly.
    useUiStore.setState({ startupReady: false });
    renderHook(() => useInboundMessageRouter());

    expect(useUiStore.getState().startupReady).toBe(false);

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });

    expect(useUiStore.getState().startupReady).toBe(true);
  });

  it("requests CLEAR_WORKFLOW when startup completes with no workflow or persisted path", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });

    expect(postMessageMock).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLEAR_WORKFLOW,
    });
  });

  it("requests recent workflows once the handshake settles if none have loaded", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();
    useUiStore.setState({ recentWorkflows: [], recentWorkflowsLoaded: false });

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });

    expect(postMessageMock).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS,
    });
  });

  it("re-requests recent workflows on a reconnect, since pushes sent while disconnected are lost", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();
    useUiStore.getState().setRecentWorkflows([]);

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });

    expect(postMessageMock).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS,
    });
  });

  it("resends snapshot content requests that a dropped connection lost", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    const { result } = renderHook(() => {
      useInboundMessageRouter();
      return useWorkspaceSnapshotContent();
    });
    void result.current(
      {
        workflowKey: "workflow-a" as WorkflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      },
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      "src/lost.ts"
    );
    postMessageMock.mockClear();

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });

    const resent = postMessageMock.mock.calls
      .map(([message]) => message)
      .filter(
        (message) =>
          message.type === MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT
      );
    expect(resent).toHaveLength(1);
    expect(resent[0]).toMatchObject({ path: "src/lost.ts" });

    // Settle it, so its timeout doesn't outlive the test.
    act(() => {
      dispatch(MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT, {
        requestId: resent[0].requestId,
      });
    });
  });

  it("recovers an installed MCP server list that a dropped connection lost", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    useMcpManagerStore.setState({ managedServers: undefined });
    renderHook(() => useInboundMessageRouter());
    useMcpManagerStore.getState().requestServers();
    postMessageMock.mockClear();

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });
    expect(postMessageMock).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SERVERS,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.MCP_REGISTRY_SERVERS_UPDATE, { servers: [] });
    });
    expect(useMcpManagerStore.getState().isLoadingRegistry).toBe(false);
  });

  it("keeps the host's time zone from the recent-workflows list", () => {
    useUiStore.setState({ hostTimeZone: undefined });
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.RECENT_WORKFLOWS, {
        workflows: [],
        seq: 1,
        hostTimeZone: "America/New_York",
      });
    });
    expect(useUiStore.getState().hostTimeZone).toBe("America/New_York");

    // A list from an older host that sends no zone keeps the known one.
    act(() => {
      dispatch(MESSAGE_TYPES.RECENT_WORKFLOWS, { workflows: [], seq: 2 });
    });
    expect(useUiStore.getState().hostTimeZone).toBe("America/New_York");
  });

  it("applies a pushed recent-workflow row", () => {
    useUiStore.getState().setRecentWorkflows([], 100);
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.RECENT_WORKFLOW_UPDATED, {
        workflow: {
          address: {
            workflowKey: "wf-new",
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
          workflowName: "Brand new",
          executionState: EXECUTION_STATES.IDLE,
        },
        seq: 200,
      });
    });

    expect(
      useUiStore.getState().recentWorkflows.map((w) => w.workflowName)
    ).toEqual(["Brand new"]);
  });

  it("does not request CLEAR_WORKFLOW when a persisted workflow path is pending", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();

    useUiStore
      .getState()
      .setActiveWorkflowWorkingFilePath(
        "c:/dev/ctrlyoke/.ctrlyoke/.runs/example/run-2026-01-01T00-00-00-000Z/workflow.ctrlyoke.json"
      );

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.STARTUP_COMPLETE);
    });

    expect(postMessageMock).not.toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLEAR_WORKFLOW,
    });
  });
});

// ---------------------------------------------------------------------------
// EXECUTION_STATE_CHANGED
// ---------------------------------------------------------------------------

describe("HEADLESS_CONTROL_TARGET_CHANGED", () => {
  it("stores open targets and removes them when the channel closes", () => {
    renderHook(() => useInboundMessageRouter());
    const target = {
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex: 2,
      harnessId: HARNESS_IDS.QWEN_CLI,
      steerDelivery: HEADLESS_STEER_DELIVERIES.QUEUE,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED, {
        ...target,
        isOpen: true,
      });
    });

    expect(
      useTerminalStore.getState().headlessControlTargets["workflow-1"]
    ).toMatchObject([{ ...target, isOpen: true }]);

    act(() => {
      dispatch(MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED, {
        ...target,
        isOpen: false,
      });
    });

    expect(
      useTerminalStore.getState().headlessControlTargets["workflow-1"]
    ).toBeUndefined();
  });
});

describe("EXECUTION_STATE_CHANGED", () => {
  it("stores and clears a pause reason on state changes", () => {
    renderHook(() => useInboundMessageRouter());
    const reason = {
      code: "usage-guard",
      harnessId: "claude-cli",
      windowLabel: "5h",
      percentUsed: 90,
      threshold: 90,
      message: "Quota reached",
    };
    act(() =>
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.PAUSED,
        pauseReason: reason,
      })
    );
    expect(useWorkflowStore.getState().pauseReason).toEqual(reason);
    act(() =>
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.RUNNING,
      })
    );
    expect(useWorkflowStore.getState().pauseReason).toBeUndefined();
  });

  it("updates workflowStore executionState to RUNNING", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.RUNNING,
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );
  });

  it("updates to PAUSED", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.PAUSED,
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.PAUSED
    );
  });

  it("updates to STOPPED", () => {
    useUiStore.setState({ activeWorkflowId: "workflow-1" });
    useTerminalStore.getState().updateHeadlessControlTarget({
      type: MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED,
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex: 0,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      steerDelivery: HEADLESS_STEER_DELIVERIES.INJECT,
      isOpen: true,
    });
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        workflowId: "workflow-1",
        state: EXECUTION_STATES.STOPPED,
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.STOPPED
    );
    expect(useTerminalStore.getState().headlessControlTargets).toEqual({});
  });

  it("clears targets when an inactive workflow ends", () => {
    useUiStore.setState({ activeWorkflowId: "workflow-2" });
    useTerminalStore.getState().updateHeadlessControlTarget({
      type: MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED,
      workflowId: "workflow-1",
      controlSessionId: "control-1",
      stepIndex: 0,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      steerDelivery: HEADLESS_STEER_DELIVERIES.INJECT,
      isOpen: true,
    });
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        workflowId: "workflow-1",
        state: EXECUTION_STATES.STOPPED,
      });
    });

    expect(useTerminalStore.getState().headlessControlTargets).toEqual({});
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.IDLE
    );
  });
});

// ---------------------------------------------------------------------------
// EXECUTION_COMPLETED
// ---------------------------------------------------------------------------

describe("EXECUTION_COMPLETED", () => {
  it("sets executionState to COMPLETED", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_COMPLETED);
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
  });

  it("marks non-terminal prompt statuses completed", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
      useWorkflowStore.getState().setStepStatus(0, STEP_STATUS.COMPLETED);
      useWorkflowStore.getState().setStepStatus(1, STEP_STATUS.RUNNING);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_COMPLETED);
    });

    const prompts = useWorkflowStore.getState().steps;
    expect((prompts[0] as any).status).toBe(STEP_STATUS.COMPLETED);
    expect((prompts[1] as any).status).toBe(STEP_STATUS.COMPLETED);
    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("releases the executing run so the header can offer Re-run immediately", () => {
    renderHook(() => useInboundMessageRouter());
    const runRef = "run-2026-07-20T12-00-00-000Z";
    useUiStore.setState({
      executionRunRef: runRef,
      runSummaries: [
        {
          workflowKey: "workflow-1" as never,
          runRef: runRef as never,
          runDirectory: "/runs/workflow-1/current",
          runId: 1,
          startedAt: 1,
          executionState: EXECUTION_STATES.RUNNING,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_COMPLETED);
    });

    const ui = useUiStore.getState();
    expect(ui.executionRunRef).toBeNull();
    expect(ui.runSummaries[0].executionState).toBe(EXECUTION_STATES.COMPLETED);
  });
});

// ---------------------------------------------------------------------------
// NOTIFICATION_EVENT
// ---------------------------------------------------------------------------

describe("NOTIFICATION_EVENT", () => {
  it("enqueues only in standalone mode", () => {
    const event = {
      id: "workflow:wf-1:completed",
      title: "ctrlyoke - Workflow Complete",
      body: "workflow completed",
      severity: "warning",
      tag: "workflow:wf-1",
      kind: "workflow",
    };

    act(() => {
      createMessageHandlers(true)[MESSAGE_TYPES.NOTIFICATION_EVENT]({ event });
    });
    expect(useUiStore.getState().toastQueue).toHaveLength(1);

    useUiStore.getState().clearToasts();
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.NOTIFICATION_EVENT]({ event });
    });
    expect(useUiStore.getState().toastQueue).toEqual([]);
  });

  it("keeps panel completion events native while delegating browser delivery", () => {
    renderHook(() => useInboundMessageRouter());

    const fullSettings: FullGlobalSettings = {
      settings: {
        notifications: {
          vscode: { enabled: true },
          browser: { mode: "connectedOnly" },
          events: {
            workflowComplete: "all",
            promptComplete: "none",
          },
          includeWorkflowName: true,
          includePromptName: true,
          onlyWhenWindowUnfocused: true,
        },
      } as any,
      sources: {
        notifications: "user",
      },
      isMultiRoot: false,
    };
    useSettingsStore.getState().setFullGlobalSettings(fullSettings);

    act(() => {
      dispatch(MESSAGE_TYPES.NOTIFICATION_EVENT, {
        event: {
          id: "workflow:wf-1:completed",
          title: "ctrlyoke - Workflow Timed Out",
          body: "refactor.ctrlyoke.yaml - completed 2 of 4 prompts before timeout",
          severity: "warning",
          tag: "workflow:wf-1",
          kind: "workflow",
          url: "https://example.test/?token=abc",
        },
      });
    });

    expect(useUiStore.getState().toastQueue).toEqual([]);
    expect(handleCompletionNotificationEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "workflow:wf-1:completed",
        severity: "warning",
      }),
      fullSettings
    );
  });

  it("ignores malformed notification events", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.NOTIFICATION_EVENT, {
        event: { body: "missing required fields" },
      });
    });

    expect(useUiStore.getState().toastQueue).toEqual([]);
    expect(handleCompletionNotificationEventMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// USER_FEEDBACK
// ---------------------------------------------------------------------------

describe("USER_FEEDBACK", () => {
  it("enqueues operational feedback in both standalone and panel modes", () => {
    const feedback = {
      id: "feedback-1",
      severity: USER_FEEDBACK_SEVERITY.SUCCESS,
      message: "Workflow saved",
    };

    for (const standalone of [true, false]) {
      useUiStore.getState().clearToasts();
      act(() => {
        createMessageHandlers(standalone)[MESSAGE_TYPES.USER_FEEDBACK](
          feedback
        );
      });

      expect(useUiStore.getState().toastQueue).toHaveLength(1);
      expect(useUiStore.getState().toastQueue[0]).toEqual(
        expect.objectContaining(feedback)
      );
    }
  });

  it("maps severity and passes through detail and dedupeKey", () => {
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.USER_FEEDBACK]({
        id: "feedback-2",
        severity: USER_FEEDBACK_SEVERITY.ERROR,
        message: "Workflow failed",
        detail: "The end condition failed.",
        dedupeKey: "workflow-failed",
      });
    });

    expect(useUiStore.getState().toastQueue[0]).toMatchObject({
      id: "feedback-2",
      message: "Workflow failed",
      severity: USER_FEEDBACK_SEVERITY.ERROR,
      detail: "The end condition failed.",
      dedupeKey: "workflow-failed",
    });
  });

  it.each([
    {},
    { id: "feedback-2", severity: USER_FEEDBACK_SEVERITY.INFO },
    {
      id: "feedback-3",
      severity: USER_FEEDBACK_SEVERITY.INFO,
      message: 42,
    },
    {
      id: "feedback-4",
      severity: "unknown",
      message: "invalid severity",
    },
  ])("ignores malformed payload %#", (payload) => {
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.USER_FEEDBACK](payload);
    });

    expect(useUiStore.getState().toastQueue).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// OPEN_HARNESS_DIR_RESULT
// ---------------------------------------------------------------------------

describe("OPEN_HARNESS_DIR_RESULT", () => {
  it("opens the workspace viewer at the directory when OS reveal is unsupported", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.OPEN_HARNESS_DIR_RESULT, {
        success: true,
        path: ".claude/skills",
      });
    });

    expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);
    expect(useWorkspaceViewerStore.getState().pendingNavigation).toEqual({
      type: "directory",
      dirPath: ".claude/skills",
    });
  });

  it("uses native panel feedback when the folder could not be opened", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.OPEN_HARNESS_DIR_RESULT, {
        success: false,
        error:
          "The workspace skill folder does not exist yet: C:\\dev\\ctrlyoke\\.ctrlyoke\\skills",
      });
    });

    expect(useUiStore.getState().toastQueue).toEqual([]);
    expect(window.vscodeApi?.postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
      message:
        "The workspace skill folder does not exist yet: C:\\dev\\ctrlyoke\\.ctrlyoke\\skills",
      severity: USER_FEEDBACK_SEVERITY.WARNING,
    });
  });
});

// ---------------------------------------------------------------------------
// OUTPUT_HISTORY_LOADED
// ---------------------------------------------------------------------------

describe("OUTPUT_HISTORY_LOADED", () => {
  it("keeps the output view live when the newest run history arrives during execution", () => {
    renderHook(() => useInboundMessageRouter());
    const persistedEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: {
        prompt: "Step 1",
        response: "persisted output",
        elapsed: 1,
        isStreaming: false,
      },
      timestampMs: 1000,
      sequence: 0,
    };

    act(() => {
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      useUiStore.getState().setHistoryView();
      useWorkflowStore.getState().appendLiveEntry({
        ...persistedEntry,
        cliOutput: {
          ...persistedEntry.cliOutput,
          structured: {
            events: [{ type: "text", data: { text: "newer buffered output" } }],
            metadata: {},
          },
        },
        timestampMs: 1100,
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.OUTPUT_HISTORY_LOADED, {
        history: {
          runId: "run-1",
          startedAt: 1000,
          completedAt: undefined,
          executionState: EXECUTION_STATES.RUNNING,
          orderedEntries: [persistedEntry],
          promptOutputs: {},
        },
        availableRuns: 1,
        currentRunIndex: 0,
      });
    });

    expect(useUiStore.getState().isViewingHistory).toBe(false);
    expect(useWorkflowStore.getState().historyOutputs).toBeNull();
    expect(useWorkflowStore.getState().liveOrderedEntries).toHaveLength(1);
    const [liveEntry] = useWorkflowStore.getState().liveOrderedEntries;
    expect(
      liveEntry && "cliOutput" in liveEntry
        ? getStepOutputText(
            { output: liveEntry.cliOutput },
            StepOutputTextMode.TRANSCRIPT
          )
        : null
    ).toBe("newer buffered output");
  });

  it("loads history when the manifest is completed even if the webview state is still running (race condition fix)", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.OUTPUT_HISTORY_LOADED, {
        history: {
          runId: 1,
          startedAt: 1000,
          completedAt: 2000,
          executionState: EXECUTION_STATES.COMPLETED,
          orderedEntries: [],
          promptOutputs: {},
        },
        availableRuns: 1,
        currentRunIndex: 0,
      });
    });

    // History must be loaded — the completed manifest overrules the stale webview state
    expect(useWorkflowStore.getState().historyOutputs).not.toBeNull();
    expect(useUiStore.getState().isViewingHistory).toBe(true);
  });

  it.each([
    ["a run view", false],
    ["a child run", true],
  ])(
    "carries the history result's attempt into find for %s",
    (_name, child) => {
      renderHook(() => useInboundMessageRouter());
      const run = {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-20T10-30-00-000Z" as never,
      } as const;
      const address = child
        ? {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
            base: run,
            inlinePath: ["step-1"],
          }
        : run;

      act(() => {
        useUiStore.getState().setPendingHistorySearchNavigation({
          address: run,
          findQuery: "needle",
          target: { kind: "queue", stepIndex: 0 },
          runIndex: 1,
          attemptIndex: 2,
        });
        // The host shows a child run's frame before it sends the child's snapshot.
        if (child) {
          useUiStore.setState({
            inlineFrames: [{ mode: INLINE_FRAME_MODES.RUN, address } as never],
          });
        }
        dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
          address,
          workingFile: { workflowName: "History", steps: [] },
          workflowProperties: {},
          runSummaries: [],
        });
      });

      expect(useUiStore.getState().pendingFindRequest).toEqual({
        query: "needle",
        preferredTarget: { kind: "queue", stepIndex: 0 },
        runIndex: 1,
        attemptIndex: 2,
      });
    }
  );

  it("opens output find with the pending history query and clears staged navigation", () => {
    renderHook(() => useInboundMessageRouter());

    const address = {
      workflowKey: "wf-1" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    } as const;

    act(() => {
      useUiStore.getState().setPendingHistorySearchNavigation({
        address,
        findQuery: "needle",
        target: { kind: "queue", stepIndex: 0 },
      });
      useUiStore
        .getState()
        .toggleHiddenOutputTarget(workflowViewAddressKey(address), "queue:0");
    });

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: { workflowName: "History", steps: [] },
        workflowProperties: {},
        runSummaries: [],
        history: {
          runId: 2,
          startedAt: 1000,
          completedAt: 2000,
          executionState: EXECUTION_STATES.COMPLETED,
          orderedEntries: [],
          promptOutputs: {},
        },
      });
    });

    expect(useUiStore.getState().pendingFindRequest).toEqual({
      query: "needle",
      preferredTarget: { kind: "queue", stepIndex: 0 },
    });
    expect(useUiStore.getState().pendingHistorySearchNavigation).toBeNull();
    // The router changes no filter: OutputSection shows the result once the
    // run's attempts are known.
    expect(
      getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        workflowViewAddressKey(address)
      )
    ).toMatchObject({
      hiddenTargetKeys: ["queue:0"],
      expandedHiddenRunKeys: [],
      hiddenSubagentKeys: [],
    });
    expect(useUiStore.getState().outputHiddenKindsDraft).toBeNull();
  });

  it("applies activeStepIndices from a live RUN_VIEW_LOADED snapshot", () => {
    // activeStepIndices has no persisted `_runtime` counterpart — it only
    // reaches the client when the backend bound a live WorkflowInstance to
    // this address (WorkflowOrchestrator.deliverRunView). Terminal-deletion
    // gating (isTerminalSessionInUseByActiveStep) depends on this being
    // fresh after switching to a running workflow, not left over from
    // whatever was previously displayed.
    renderHook(() => useInboundMessageRouter());

    const address = {
      workflowKey: "wf-running" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    } as const;

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: { workflowName: "Running", steps: [{ prompt: "one" }] },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        activeStepIndices: [1],
      });
    });

    expect(useWorkflowStore.getState().activeStepIndices).toEqual([1]);
  });

  it("defaults activeStepIndices to empty when a RUN_VIEW_LOADED snapshot omits it", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useWorkflowStore.getState().setActiveStepIndices([3]);
    });

    const address = {
      workflowKey: "wf-idle" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    } as const;

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: { workflowName: "Idle", steps: [{ prompt: "one" }] },
        workflowProperties: {},
        runSummaries: [],
        history: null,
      });
    });

    expect(useWorkflowStore.getState().activeStepIndices).toEqual([]);
  });
});

describe("RUN_VIEW_LOADED navigation identity", () => {
  it("does not clear an optimistically selected run while its snapshot loads", () => {
    renderHook(() => useInboundMessageRouter());
    const source = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    };
    const target = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T11-30-00-000Z" as never,
    };

    act(() => {
      useUiStore.getState().setDisplayedRunView(source, [], undefined);
    });
    const requestId = useUiStore
      .getState()
      .requestRunViewLoad(target, [], undefined);
    const observedAddresses: Array<typeof target | null> = [];
    const unsubscribe = useUiStore.subscribe((state) => {
      observedAddresses.push(
        state.displayedViewAddress as typeof target | null
      );
    });

    try {
      act(() => {
        dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
          requestId,
          address: target,
          workingFile: { workflowName: "Selected run", steps: [] },
          workflowProperties: {},
          runSummaries: [],
          history: {
            runId: 2,
            startedAt: 1000,
            completedAt: 2000,
            executionState: EXECUTION_STATES.COMPLETED,
            orderedEntries: [],
            promptOutputs: {},
          },
        });
      });
    } finally {
      unsubscribe();
    }

    expect(observedAddresses).not.toContain(null);
    expect(useUiStore.getState().displayedViewAddress).toEqual(target);
    expect(useUiStore.getState().isViewingHistory).toBe(true);
    expect(useWorkflowStore.getState().historyOutputs).not.toBeNull();
  });

  it("applies the snapshot when its own ACTIVE_WORKFLOW_CHANGED announcement precedes it", () => {
    renderHook(() => useInboundMessageRouter());
    const target = {
      workflowKey: "wf-switch" as never,
      kind: "run" as const,
      runRef: "run-2026-07-22T12-00-00-000Z" as never,
    };

    // Cross-lineage dropdown switch: request issued, then the backend answers
    // with ACTIVE_WORKFLOW_CHANGED (carrying the requestId) before the
    // requestful RUN_VIEW_LOADED snapshot.
    const requestId = useUiStore
      .getState()
      .requestRunViewLoad(target, [], undefined);

    act(() => {
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "instance-switch",
        workingFilePath: null,
        requestId,
      });
    });
    // The announcement must not cancel the request it is answering — neither
    // the pending id nor the switch overlay/header-rename state.
    expect(useUiStore.getState().pendingRunViewRequestId).toBe(requestId);
    expect(useUiStore.getState().pendingRunViewSwitch?.requestId).toBe(
      requestId
    );

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        requestId,
        address: target,
        workingFile: { workflowName: "Switched workflow", steps: [] },
        workflowProperties: {},
        runSummaries: [],
        history: {
          runId: 1,
          startedAt: 1000,
          completedAt: 2000,
          executionState: EXECUTION_STATES.COMPLETED,
          orderedEntries: [],
          promptOutputs: {},
        },
      });
    });

    expect(useWorkflowStore.getState().workflowName).toBe("Switched workflow");
    expect(useUiStore.getState().displayedViewAddress).toEqual(target);
    expect(useUiStore.getState().pendingRunViewRequestId).toBeNull();
    // Applying the snapshot ends the switch: overlay down, header back to store.
    expect(useUiStore.getState().pendingRunViewSwitch).toBeNull();
  });

  it("still cancels a stale pending request on a backend-initiated switch", () => {
    renderHook(() => useInboundMessageRouter());
    const target = {
      workflowKey: "wf-stale" as never,
      kind: "draft" as const,
    };

    // A request whose response was lost leaves a stale pending id; a
    // backend-initiated switch (no requestId) must clear it so the follow-up
    // requestless replay is not suppressed forever.
    const staleRequestId = useUiStore
      .getState()
      .requestRunViewLoad(target, [], undefined);
    expect(useUiStore.getState().pendingRunViewRequestId).toBe(staleRequestId);

    act(() => {
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "instance-backend",
        workingFilePath: null,
      });
    });

    expect(useUiStore.getState().pendingRunViewRequestId).toBeNull();
    // The abandoned switch's overlay must come down with its request.
    expect(useUiStore.getState().pendingRunViewSwitch).toBeNull();
  });

  it("accepts a reconnect snapshot when retained content no longer matches its applied address", () => {
    renderHook(() => useInboundMessageRouter());
    const workflowId = "execution-mode-instance";
    const address = {
      workflowKey: "execution-mode" as never,
      kind: "run" as const,
      runRef: "run-2026-08-02T21-09-53-340Z" as never,
    };

    act(() => {
      useUiStore.setState({
        activeWorkflowId: workflowId,
        displayedViewAddress: address,
        appliedViewAddress: address,
        displayedDefinitionRevision: 1,
        appliedDefinitionRevision: 1,
        displayedDescriptorRevision: 1,
      });
      useWorkflowStore.getState().loadWorkflow({
        fileName: "workflow.ctrlyoke.json",
        workflowName: "staging order",
        steps: [makePrompt("stale 1"), makePrompt("stale 2")],
      });
    });

    act(() => {
      // replayWorkflowStateTo announces the binding before its authoritative,
      // requestless snapshot. The instance ID may be unchanged on reconnect.
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, { workflowId });
    });

    expect(useUiStore.getState().appliedViewAddress).toBeNull();

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Execution mode",
          definitionRevision: 1,
          steps: [makePrompt("current")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
      });
    });

    expect(useWorkflowStore.getState().workflowName).toBe("Execution mode");
    expect(useWorkflowStore.getState().steps).toHaveLength(1);
    expect(useUiStore.getState().appliedViewAddress).toEqual(address);
  });

  it("hydrates an executing run's full history before overlaying buffered output", () => {
    renderHook(() => useInboundMessageRouter());
    const workflowId = "instance-atomic";
    const address = {
      workflowKey: "wf-atomic" as never,
      kind: "run" as const,
      runRef: "run-2026-07-22T10-30-00-000Z" as never,
    };
    const earlierPersistedEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: { response: "earlier persisted history" },
      timestampMs: 1000,
      sequence: 0,
    };
    const persistedCurrentEntry = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: { response: "persisted current output" },
      timestampMs: 1500,
      sequence: 1,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, { workflowId });
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Atomic snapshot",
          definitionRevision: 3,
          steps: [makePrompt("Step 1"), makePrompt("Step 2")],
          _runtime: {
            executionState: EXECUTION_STATES.RUNNING,
            currentIndex: 1,
          },
        },
        workflowProperties: {},
        runSummaries: [
          {
            workflowKey: address.workflowKey,
            runRef: address.runRef,
            startedAt: 1000,
            executionState: EXECUTION_STATES.RUNNING,
            stepCount: 2,
          },
        ],
        executionRunRef: address.runRef,
        history: {
          runId: 1,
          startedAt: 1000,
          executionState: EXECUTION_STATES.RUNNING,
          orderedEntries: [earlierPersistedEntry, persistedCurrentEntry],
          promptOutputs: {},
        },
        descriptorRevision: 2,
      });
      dispatch(MESSAGE_TYPES.CLI_OUTPUT, {
        workflowId,
        stepIndex: 1,
        output: {
          response: "newer buffered output",
          timestampMs: 2001,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
    });

    const workflow = useWorkflowStore.getState();
    expect(workflow.historyOutputs).toBeNull();
    expect(workflow.liveOrderedEntries).toHaveLength(2);
    expect(workflow.liveOrderedEntries[0]).toEqual(earlierPersistedEntry);
    expect(
      "cliOutput" in workflow.liveOrderedEntries[1]
        ? getStepOutputText(
            { output: workflow.liveOrderedEntries[1].cliOutput },
            StepOutputTextMode.TRANSCRIPT
          )
        : null
    ).toBe("newer buffered output");
    expect(useUiStore.getState().isViewingHistory).toBe(false);
    expect(useUiStore.getState().displayedViewAddress).toEqual(address);
  });
});

describe("RUN_VIEW_LOADED same-view replay", () => {
  it("preserves step and live-entry identities when an identical snapshot is replayed", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-replay" as never,
      kind: "run" as const,
      runRef: "run-2026-07-23T09-00-00-000Z" as never,
    };
    const makeSnapshot = () => ({
      address,
      workingFile: {
        workflowName: "Replayed run",
        definitionRevision: 2,
        steps: [makePrompt("Step 1"), makePrompt("Step 2")],
        _runtime: {
          executionState: EXECUTION_STATES.RUNNING,
          currentIndex: 0,
        },
      },
      workflowProperties: { model: "some-model" },
      runSummaries: [],
      executionRunRef: address.runRef,
      history: {
        runId: 1,
        startedAt: 1000,
        executionState: EXECUTION_STATES.RUNNING,
        orderedEntries: [
          {
            kind: OUTPUT_HISTORY_KINDS.CLI,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            runIndex: 0,
            attemptIndex: 0,
            cliOutput: { response: "persisted output", timestampMs: 1100 },
            timestampMs: 1100,
            sequence: 0,
          },
        ],
        promptOutputs: {},
      },
      descriptorRevision: 1,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, makeSnapshot());
    });

    const before = useWorkflowStore.getState();
    const stepsBefore = before.steps;
    const entriesBefore = before.liveOrderedEntries;
    expect(stepsBefore).toHaveLength(2);
    expect(entriesBefore).toHaveLength(1);

    // A property edit's run-view invalidation used to replay this exact
    // snapshot. The replay must not hand the output pane fresh identities —
    // that's what made rendered rows and diffs visibly redraw.
    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, makeSnapshot());
    });

    const after = useWorkflowStore.getState();
    expect(after.steps).toBe(stepsBefore);
    expect(after.liveOrderedEntries).toBe(entriesBefore);
  });

  it("still clears runtime state when the snapshot carries a new definition revision", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-replay-rev" as never,
      kind: "run" as const,
      runRef: "run-2026-07-23T10-00-00-000Z" as never,
    };
    const makeSnapshot = (definitionRevision: number, prompt: string) => ({
      address,
      workingFile: {
        workflowName: "Edited run",
        definitionRevision,
        steps: [makePrompt(prompt)],
      },
      workflowProperties: {},
      runSummaries: [],
      history: {
        runId: 1,
        startedAt: 1000,
        completedAt: 2000,
        executionState: EXECUTION_STATES.COMPLETED,
        orderedEntries: [],
        promptOutputs: {},
      },
      descriptorRevision: 1,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, makeSnapshot(1, "original"));
    });
    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, makeSnapshot(2, "edited"));
    });

    const workflow = useWorkflowStore.getState();
    expect(
      workflow.steps.map((step) => ("prompt" in step ? step.prompt : undefined))
    ).toEqual(["edited"]);
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(2);
  });

  // The undo history is scoped to the address, not to a revision of it. Every
  // run-addressed write pushes a full invalidation snapshot back to the very
  // client that made it, one revision ahead of the applied head — so clearing
  // the history on a revision bump erased the entry the client's own edit had
  // just recorded, and made the first undo throw away the rest of the stack.
  it("keeps the undo history when the same address advances a revision", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-replay-undo" as never,
      kind: "run" as const,
      runRef: "run-2026-07-23T11-00-00-000Z" as never,
    };
    const makeSnapshot = (definitionRevision: number, prompt: string) => ({
      address,
      workingFile: {
        workflowName: "Edited run",
        definitionRevision,
        steps: [makePrompt(prompt)],
      },
      workflowProperties: {},
      runSummaries: [],
      descriptorRevision: 1,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, makeSnapshot(1, "original"));
    });
    // Stand in for a local edit the client recorded before its own
    // invalidation snapshot came back.
    act(() => {
      useWorkflowStore.getState().setPrompts([makePrompt("edited")]);
    });
    expect(
      useWorkflowStore.temporal.getState().pastStates.length
    ).toBeGreaterThan(0);

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, makeSnapshot(2, "edited"));
    });

    expect(
      useWorkflowStore.temporal.getState().pastStates.length
    ).toBeGreaterThan(0);
  });

  it("clears the undo history when a definition rollback restarts the epoch", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-replay-rollback" as never,
      kind: "run" as const,
      runRef: "run-2026-07-23T12-00-00-000Z" as never,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Discarded run",
          definitionRevision: 3,
          steps: [makePrompt("original")],
        },
        workflowProperties: {},
        runSummaries: [],
        descriptorRevision: 2,
      });
    });
    act(() => {
      useWorkflowStore.getState().setPrompts([makePrompt("edited")]);
    });
    expect(
      useWorkflowStore.temporal.getState().pastStates.length
    ).toBeGreaterThan(0);

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Discarded run",
          definitionRevision: 2,
          steps: [makePrompt("original")],
        },
        workflowProperties: {},
        runSummaries: [],
        descriptorRevision: 3,
        definitionRollback: { fromRevision: 3 },
      });
    });

    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(0);
  });
});

describe("output bookmark dashboard state", () => {
  const address = {
    workflowKey: "bookmark-routing" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: "run-bookmarks" as never,
  };
  const firstBookmark = {
    id: "first",
    anchor: { sequence: 2, eventIndex: 0, eventType: "text", snippet: "hello" },
    color: "orange",
    createdAt: 1,
  };
  const secondBookmark = { ...firstBookmark, id: "second" };
  const snapshot = (
    runAddress: typeof address,
    bookmarks: (typeof firstBookmark)[]
  ) => ({
    address: runAddress,
    workingFile: {
      workflowName: "Bookmarks",
      definitionRevision: 1,
      steps: [],
    },
    workflowProperties: {},
    runSummaries: [],
    history: null,
    descriptorRevision: 1,
    bookmarks,
  });
  const apply = (type: string, payload: Record<string, unknown>) => {
    const handler = createMessageHandlers()[type];
    if (!handler) throw new Error(`Missing ${type} handler`);
    handler(payload as never);
  };

  it("loads the list only from an accepted run view and ignores a stale load", () => {
    renderHook(() => useInboundMessageRouter());
    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, snapshot(address, [firstBookmark]))
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      firstBookmark,
    ]);
    expect(useWorkflowStore.getState().outputBookmarksRunAddress).toEqual({
      workflowKey: address.workflowKey,
      runRef: address.runRef,
    });

    useUiStore.setState({ pendingRunViewRequestId: "newer-request" });
    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        ...snapshot(address, [secondBookmark]),
        requestId: "older-request",
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      firstBookmark,
    ]);
  });

  it("replaces the shown run list from the host and ignores another run", () => {
    renderHook(() => useInboundMessageRouter());
    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, snapshot(address, [firstBookmark]))
    );
    expect(useWorkflowStore.getState().outputBookmarksRunAddress).toEqual({
      workflowKey: address.workflowKey,
      runRef: address.runRef,
    });
    act(() =>
      apply(MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED, {
        run: { workflowKey: address.workflowKey, runRef: address.runRef },
        bookmarks: [secondBookmark],
        bookmarksReadOnly: true,
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      secondBookmark,
    ]);
    expect(useWorkflowStore.getState().outputBookmarksReadOnly).toBe(true);

    act(() =>
      apply(MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED, {
        run: { workflowKey: address.workflowKey, runRef: "other-run" as never },
        bookmarks: [firstBookmark],
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      secondBookmark,
    ]);
  });

  it("keeps the shown run's bookmarks through a replay and a restart in place", () => {
    renderHook(() => useInboundMessageRouter());
    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, snapshot(address, [firstBookmark]))
    );

    // Sent right after the run view, for the same run, with no list of its own.
    act(() =>
      apply(MESSAGE_TYPES.SESSION_RESTORED, {
        fileName: "bookmarks.json",
        steps: [],
        definitionRevision: 1,
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      firstBookmark,
    ]);

    // No run view follows when the run is already the one on screen.
    act(() =>
      apply(MESSAGE_TYPES.EXECUTION_STARTED, {
        fileName: "bookmarks.json",
        totalSteps: 0,
        isContinuation: true,
        preserveStepCount: 0,
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      firstBookmark,
    ]);

    act(() =>
      apply(MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED, {
        run: { workflowKey: address.workflowKey, runRef: address.runRef },
        bookmarks: [secondBookmark],
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([
      secondBookmark,
    ]);
  });

  it("clears bookmarks when another workflow replaces the view", () => {
    renderHook(() => useInboundMessageRouter());
    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, snapshot(address, [firstBookmark]))
    );
    act(() =>
      apply(MESSAGE_TYPES.FILE_SELECTED, { fileName: "other.json", steps: [] })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([]);
    expect(useWorkflowStore.getState().outputBookmarksRunAddress).toBeNull();
  });

  it("clears bookmarks when switching to another run or a draft", () => {
    renderHook(() => useInboundMessageRouter());
    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, snapshot(address, [firstBookmark]))
    );
    const otherRun = {
      ...address,
      workflowKey: "bookmark-routing-other" as never,
      runRef: "run-other" as never,
    };
    act(() => apply(MESSAGE_TYPES.RUN_VIEW_LOADED, snapshot(otherRun, [])));
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([]);
    expect(useWorkflowStore.getState().outputBookmarksRunAddress).toEqual({
      workflowKey: otherRun.workflowKey,
      runRef: otherRun.runRef,
    });

    act(() =>
      apply(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: {
          workflowKey: address.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        workingFile: { workflowName: "Draft", steps: [] },
        workflowProperties: {},
        runSummaries: [],
        history: null,
      })
    );
    expect(useWorkflowStore.getState().outputBookmarks).toEqual([]);
    expect(useWorkflowStore.getState().outputBookmarksRunAddress).toBeNull();
  });
});

describe("RUN_VIEW_LOADED stale execution state regression", () => {
  // Reproduces the "ExecutingStepHighlight / Running badge flashes then
  // vanishes" bug: pressing Run on a brand-new draft promotes it to a run and
  // starts execution. EXECUTION_STARTED lands first and sets RUNNING, but
  // `syncExecutingRunViews` reads the promoted run's working file straight off
  // disk to build this client's first RUN_VIEW_LOADED for the new run
  // address — a read that can finish before the executor's own write
  // persists RUNNING, so it carries the pre-start "idle" snapshot. That
  // snapshot must not be allowed to revert the live execution state just
  // because the client was still addressed at the draft a moment ago.
  it("uses authoritative live execution state when the addressed file is stale", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    const draftAddress = {
      workflowKey: "wf-fresh" as never,
      kind: "draft" as const,
    };
    const runAddress = {
      workflowKey: "wf-fresh" as never,
      kind: "run" as const,
      runRef: "run-2026-09-01T10-00-00-000Z" as never,
    };
    useUiStore.setState({
      appliedViewAddress: draftAddress,
      pendingRunViewRequestId: null,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf-fresh.yaml",
        totalSteps: 1,
      });
    });
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: runAddress,
        workingFile: {
          workflowName: "Fresh workflow",
          definitionRevision: 1,
          steps: [makePrompt("first")],
          _runtime: {
            executionState: EXECUTION_STATES.IDLE,
            currentIndex: 0,
          },
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
        // The backend always reports the lineage's executing run alongside the
        // snapshot; during the promotion race that is this very address.
        executionRunRef: runAddress.runRef,
        liveState: {
          executionState: EXECUTION_STATES.RUNNING,
          currentIndex: 0,
          steps: [makePrompt("first")],
          parallelGroups: [],
          results: [],
          finalStep: null,
          finalStepRuntime: undefined,
          workflowProperties: {},
          schemaWarnings: [],
        },
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );
  });

  // A stricter variant of the above: a brand-new workflow (New Workflow ->
  // type a prompt -> Run) whose draft never received its own RUN_VIEW_LOADED
  // before being promoted. appliedViewAddress is therefore null (or unrelated)
  // rather than naming the draft, so neither an exact address match nor a
  // same-lineage (workflowKey) match against it can ever succeed — the guard
  // must not depend on appliedViewAddress at all to catch this race, since
  // the promoted run's first-ever RUN_VIEW_LOADED is exactly this case.
  it("keeps RUNNING when a first-ever run snapshot arrives with a stale idle state and no prior applied view", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    const runAddress = {
      workflowKey: "wf-brand-new" as never,
      kind: "run" as const,
      runRef: "run-2026-09-02T01-14-06-645Z" as never,
    };
    useUiStore.setState({
      appliedViewAddress: null,
      pendingRunViewRequestId: null,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf-brand-new.yaml",
        totalSteps: 1,
      });
    });
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: runAddress,
        workingFile: {
          workflowName: "test first",
          definitionRevision: 1,
          steps: [makePrompt("just say hi")],
          _runtime: {
            executionState: EXECUTION_STATES.IDLE,
            currentIndex: 0,
          },
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
        executionRunRef: runAddress.runRef,
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );
  });

  // The other side of the guard, and the bug it originally caused: a mobile
  // PWA backgrounded mid-run misses the completion, and its resumed page
  // reconnects still holding RUNNING. The reconnect's requestless snapshot
  // carries the truth (COMPLETED) and no executionRunRef, because nothing is
  // executing that lineage any more — so it must be applied, not rejected as
  // a stale disk read. Left rejected, OutputSection reads the phantom RUNNING
  // as a live run and wipes the history this same snapshot just loaded,
  // blanking the output pane with no path back short of a workflow switch.
  it("applies a completed reconnect snapshot when nothing is executing the lineage", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    const runAddress = {
      workflowKey: "wf-resumed" as never,
      kind: "run" as const,
      runRef: "run-2026-09-06T19-10-27-671Z" as never,
    };
    useUiStore.setState({
      appliedViewAddress: runAddress,
      pendingRunViewRequestId: null,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf-resumed.yaml",
        totalSteps: 1,
      });
    });
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: runAddress,
        workingFile: {
          workflowName: "Rainbow plan",
          definitionRevision: 1,
          steps: [makePrompt("first")],
          _runtime: {
            executionState: EXECUTION_STATES.COMPLETED,
            currentIndex: 1,
          },
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
        // Nothing is executing this lineage any more.
        executionRunRef: undefined,
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
  });

  // A completed snapshot for an *older* run of a lineage whose newer run is
  // executing is likewise authoritative about that older run.
  it("applies a completed snapshot for a run other than the executing one", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    const olderRunAddress = {
      workflowKey: "wf-two-runs" as never,
      kind: "run" as const,
      runRef: "run-2026-09-06T18-00-00-000Z" as never,
    };
    useUiStore.setState({
      appliedViewAddress: olderRunAddress,
      pendingRunViewRequestId: null,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf-two-runs.yaml",
        totalSteps: 1,
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: olderRunAddress,
        workingFile: {
          workflowName: "Two runs",
          definitionRevision: 1,
          steps: [makePrompt("first")],
          _runtime: {
            executionState: EXECUTION_STATES.COMPLETED,
            currentIndex: 1,
          },
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
        executionRunRef: "run-2026-09-06T19-10-27-671Z",
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
  });
});

describe("run view revision snapshots", () => {
  it("ignores a late requestless snapshot that would regress an appended run", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Growing run",
          definitionRevision: 1,
          steps: [makePrompt("first"), makePrompt("second")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: {
          runId: 1,
          startedAt: 1000,
          completedAt: 2000,
          executionState: EXECUTION_STATES.COMPLETED,
          orderedEntries: [],
          promptOutputs: {},
        },
      });
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [
          makePrompt("first"),
          makePrompt("second"),
          makePrompt("appended"),
        ],
      });
    });

    expect(useWorkflowStore.getState().steps).toHaveLength(3);

    act(() => {
      // This replay began before the append and has no selector request ID. Its
      // equal revision is possible because the live queue update is delivered
      // before the post-execution identity refresh.
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Growing run",
          definitionRevision: 1,
          steps: [makePrompt("first"), makePrompt("second")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: {
          runId: 1,
          startedAt: 1000,
          completedAt: 2000,
          executionState: EXECUTION_STATES.COMPLETED,
          orderedEntries: [],
          promptOutputs: {},
        },
      });
    });

    expect(
      useWorkflowStore
        .getState()
        .steps.map((step) => ("prompt" in step ? step.prompt : undefined))
    ).toEqual(["first", "second", "appended"]);
    expect(useUiStore.getState().displayedViewAddress).toEqual(address);
  });

  it("ignores a requestless snapshot from an older definition revision", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Current run",
          definitionRevision: 3,
          steps: [makePrompt("current")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
      });
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Stale run",
          definitionRevision: 2,
          steps: [makePrompt("stale"), makePrompt("also stale")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
      });
    });

    expect(useWorkflowStore.getState().workflowName).toBe("Current run");
    expect(useWorkflowStore.getState().steps[0]).toMatchObject({
      prompt: "current",
    });
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(3);
  });

  it("accepts an authoritative draft replay after switching to a newly loaded workflow", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "previous-workflow" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-20T10-30-00-000Z" as never,
      },
    });

    act(() => {
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "new-instance",
      });
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: {
          workflowKey: "new-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        workingFile: {
          workflowName: "New workflow",
          definitionRevision: 1,
          steps: [makePrompt("first")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
      });
    });

    expect(useUiStore.getState().displayedViewAddress).toEqual({
      workflowKey: "new-workflow",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    expect(useWorkflowStore.getState().workflowName).toBe("New workflow");
  });

  it("stores definition and descriptor revisions for the next addressed edit", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: {
          workflowKey: "wf-1" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        workingFile: {
          workflowName: "Draft",
          definitionRevision: 7,
          steps: [],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 11,
        pendingRewind: {
          fromStepIndex: 2,
          baseDefinitionRevision: 6,
        },
      });
    });

    expect(useUiStore.getState().displayedDefinitionRevision).toBe(7);
    expect(useUiStore.getState().displayedDescriptorRevision).toBe(11);
    expect(useUiStore.getState().pendingRewind).toEqual({
      fromStepIndex: 2,
      baseDefinitionRevision: 6,
    });
  });

  it("applies a genuinely new workflow's snapshot even though its identity was already published without content", () => {
    // Reproduces the "new workflow switch shows test in the title" bug: a
    // WORKFLOW_VIEW_IDENTITY publish (e.g. re-emitted after a replay) can
    // advance displayedViewAddress/displayedDefinitionRevision to a new
    // lineage before that lineage's own RUN_VIEW_LOADED snapshot is applied.
    // The stale-snapshot guard must not treat the *previous* workflow's still
    // -resident 4-step content as "the current address" just because
    // displayedViewAddress now points at the 2-step target.
    renderHook(() => useInboundMessageRouter());
    const previousAddress = {
      workflowKey: "test" as never,
      kind: "run" as const,
      runRef: "run-2026-07-24T00-00-00-000Z" as never,
    };
    const targetAddress = {
      workflowKey: "new-workflow-switch" as never,
      kind: "run" as const,
      runRef: "run-2026-07-25T00-00-00-000Z" as never,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: previousAddress,
        workingFile: {
          workflowName: "test",
          definitionRevision: 1,
          steps: [
            makePrompt("a"),
            makePrompt("b"),
            makePrompt("c"),
            makePrompt("d"),
          ],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
      });
    });
    expect(useWorkflowStore.getState().steps).toHaveLength(4);

    act(() => {
      // Identity-only publish for the new lineage — no matching content ever
      // applied to workflowStore.
      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address: targetAddress,
        definitionRevision: 1,
        descriptorRevision: 1,
      });
    });
    expect(useUiStore.getState().displayedViewAddress).toEqual(targetAddress);
    expect(useUiStore.getState().appliedViewAddress).toEqual(previousAddress);
    expect(useWorkflowStore.getState().workflowName).toBe("test");

    act(() => {
      // The new lineage's own authoritative (but requestless) snapshot,
      // finally arriving on reconnect/replay.
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: targetAddress,
        workingFile: {
          workflowName: "New workflow switch",
          definitionRevision: 1,
          steps: [makePrompt("x"), makePrompt("y")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
      });
    });

    expect(useWorkflowStore.getState().workflowName).toBe(
      "New workflow switch"
    );
    expect(useWorkflowStore.getState().steps).toHaveLength(2);
    expect(useUiStore.getState().appliedViewAddress).toEqual(targetAddress);
  });

  it("adopts a regressive snapshot's newer descriptor revision while ignoring its definition", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    };
    act(() => {
      useUiStore.setState({
        displayedViewAddress: address,
        appliedViewAddress: address,
        displayedDefinitionRevision: 3,
        appliedDefinitionRevision: 3,
        displayedDescriptorRevision: 5,
      });
      useWorkflowStore.setState({
        workflowName: "Current head",
        steps: [makePrompt("prefix"), makePrompt("edited suffix")],
      });
      // A requestless invalidation snapshot whose definition read raced an
      // in-place write: its definition revision is stale, but its descriptor
      // revision already reflects the rewind's descriptor commit.
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Stale head",
          definitionRevision: 2,
          steps: [makePrompt("prefix"), makePrompt("old suffix")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 6,
      });
    });

    // Definition state stays on the newer head the client already has…
    expect(useWorkflowStore.getState().workflowName).toBe("Current head");
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(3);
    // …but the monotonic descriptor knowledge is adopted, so the next
    // Discard/Continue does not carry a superseded descriptor revision.
    expect(useUiStore.getState().displayedDescriptorRevision).toBe(6);
  });

  it("accepts the explicit definition rollback produced by discarding a continuation", () => {
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    };
    act(() => {
      useUiStore.setState({
        displayedViewAddress: address,
        appliedViewAddress: address,
        displayedDefinitionRevision: 5,
        appliedDefinitionRevision: 5,
        displayedDescriptorRevision: 10,
        pendingRewind: { fromStepIndex: 1, baseDefinitionRevision: 4 },
      });
      useWorkflowStore.setState({
        workflowName: "Pending continuation",
        steps: [makePrompt("prefix"), makePrompt("rewound suffix")],
      });

      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Committed run",
          definitionRevision: 4,
          steps: [makePrompt("prefix"), makePrompt("committed suffix")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 11,
        definitionRollback: { fromRevision: 5 },
      });
    });

    expect(useWorkflowStore.getState().workflowName).toBe("Committed run");
    expect(useWorkflowStore.getState().steps[1]).toMatchObject({
      prompt: "committed suffix",
    });
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(4);
    expect(useUiStore.getState().displayedDescriptorRevision).toBe(11);
    expect(useUiStore.getState().pendingRewind).toBeNull();
  });

  it("applies the snapshot that follows a write's early identity publish", () => {
    // Every run-addressed write now publishes WORKFLOW_VIEW_IDENTITY as soon as
    // it is durable and lets the (far slower) RUN_VIEW_LOADED snapshot follow,
    // so the client can act on the write immediately instead of echoing a
    // superseded revision for as long as the snapshot takes to build. That
    // leaves the displayed revision equal to the incoming snapshot's, so the
    // snapshot must be judged against the revision whose content is actually
    // applied — otherwise a write that removed a step is discarded as
    // regressive and the deleted step stays on screen forever.
    renderHook(() => useInboundMessageRouter());
    const address = {
      workflowKey: "wf-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T10-30-00-000Z" as never,
    };
    act(() => {
      useUiStore.setState({
        displayedViewAddress: address,
        appliedViewAddress: address,
        displayedDefinitionRevision: 7,
        appliedDefinitionRevision: 7,
        displayedDescriptorRevision: 2,
      });
      useWorkflowStore.setState({
        steps: [makePrompt("a"), makePrompt("b"), makePrompt("c")],
      });

      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address,
        definitionRevision: 8,
        descriptorRevision: 2,
      });
    });

    // Armed for the next action right away; the content is still the old one.
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(8);
    expect(useUiStore.getState().appliedDefinitionRevision).toBe(7);

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: {
          workflowName: "Deleted a step",
          definitionRevision: 8,
          steps: [makePrompt("a"), makePrompt("c")],
        },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 2,
      });
    });

    expect(useWorkflowStore.getState().steps).toHaveLength(2);
    expect(useUiStore.getState().appliedDefinitionRevision).toBe(8);
  });

  it("re-arms the next edit with the revisions a write just produced", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      displayedDefinitionRevision: 3,
      displayedDescriptorRevision: 4,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address: {
          workflowKey: "wf-1" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        definitionRevision: 4,
        descriptorRevision: 5,
      });
    });

    expect(useUiStore.getState().displayedDefinitionRevision).toBe(4);
    expect(useUiStore.getState().displayedDescriptorRevision).toBe(5);
  });

  it("does not let a write identity override a run switch still in flight", () => {
    renderHook(() => useInboundMessageRouter());
    const inFlight = { workflowKey: "wf-1" as never, kind: "run" as const };

    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          ...inFlight,
          runRef: "run-2026-07-20T11-00-00-000Z" as never,
        },
        pendingRunViewRequestId: "run-view-1",
      });
      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address: {
          ...inFlight,
          runRef: "run-2026-07-20T10-00-00-000Z" as never,
        },
        definitionRevision: 2,
        descriptorRevision: 2,
      });
    });

    expect(useUiStore.getState().displayedViewAddress).toEqual({
      ...inFlight,
      runRef: "run-2026-07-20T11-00-00-000Z",
    });
  });

  it("still applies a write identity for the address a switch is loading", () => {
    renderHook(() => useInboundMessageRouter());
    const address = { workflowKey: "wf-1" as never, kind: "draft" as const };

    act(() => {
      // A run-view request whose response was lost or rejected must not
      // suppress revisions for the address the client is actually displaying —
      // that is what left Run and every property edit rejected as a conflict.
      useUiStore.setState({
        displayedViewAddress: address,
        displayedDefinitionRevision: 3,
        displayedDescriptorRevision: 4,
        pendingRunViewRequestId: "run-view-lost",
      });
      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address,
        definitionRevision: 4,
        descriptorRevision: 5,
      });
    });

    expect(useUiStore.getState().displayedDefinitionRevision).toBe(4);
    expect(useUiStore.getState().displayedDescriptorRevision).toBe(5);
  });

  it("applies system-generated lockdown from the addressed run snapshot", () => {
    renderHook(() => useInboundMessageRouter());
    // resetUi() (in the file-level beforeEach) does not clear
    // pendingRunViewRequestId, so a prior test's in-flight request ID can
    // otherwise leak in and make RUN_VIEW_LOADED look stale below.
    useUiStore.setState({ pendingRunViewRequestId: null });
    const address = {
      workflowKey: "commit-message-generation" as never,
      kind: "run" as const,
      runRef: "run-2026-08-29T17-27-01-636Z" as never,
    };

    act(() => {
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address,
        workingFile: { workflowName: "commit-message-generation", steps: [] },
        workflowProperties: {},
        runSummaries: [],
        history: null,
        descriptorRevision: 1,
        isSystemGenerated: true,
      });
    });
    expect(useUiStore.getState().viewedLineageIsSystemGenerated).toBe(true);
  });

  it("retires the run-view request a failure answers", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({ pendingRunViewRequestId: "run-view-7" });

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_ACTION_FAILED, {
        action: "load run",
        error: "boom",
        requestId: "run-view-7",
      });
    });

    expect(useUiStore.getState().pendingRunViewRequestId).toBeNull();
  });

  // A rejected navigation must land somewhere coherent. Retiring the request
  // without undoing its optimistic address move left the header naming the
  // workflow that failed to load while the panels still rendered the previous
  // one, with every addressed control aimed at the wrong lineage.
  it("rolls the view back to the workflow still on screen when a load is rejected", () => {
    renderHook(() => useInboundMessageRouter());
    const previousAddress = {
      workflowKey: "wf-current" as never,
      kind: "draft" as const,
    };
    useUiStore.setState({
      displayedViewAddress: previousAddress,
      appliedViewAddress: previousAddress,
      displayedDefinitionRevision: 9,
      appliedDefinitionRevision: 9,
    });

    let requestId = "";
    act(() => {
      requestId = useUiStore.getState().requestRunViewLoad(
        {
          workflowKey: "wf-unreachable" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        []
      );
    });
    expect(useUiStore.getState().displayedViewAddress).toEqual({
      workflowKey: "wf-unreachable",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_ACTION_FAILED, {
        action: "load run",
        error: "ctrlyoke is still starting up — try again in a moment",
        requestId,
      });
    });

    const ui = useUiStore.getState();
    expect(ui.pendingRunViewRequestId).toBeNull();
    expect(ui.displayedViewAddress).toEqual(previousAddress);
    expect(ui.displayedDefinitionRevision).toBe(9);
  });

  it("keeps an unrelated run-view request pending on failure", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({ pendingRunViewRequestId: "run-view-8" });

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_ACTION_FAILED, {
        action: "run draft",
        error: "Definition revision conflict",
      });
    });

    expect(useUiStore.getState().pendingRunViewRequestId).toBe("run-view-8");
  });

  // A link into a deleted run used to raise "Failed to load run: ENOENT …". It
  // is a stale link, not an error.
  it("treats a deleted run as a calm notice and stays put", async () => {
    const { WebviewLog } = await import("@utils/logger");
    renderHook(() => useInboundMessageRouter());
    const parentAddress = {
      workflowKey: "wf-parent" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };
    useUiStore.setState({
      displayedViewAddress: parentAddress,
      appliedViewAddress: parentAddress,
    });
    const deletedRun = {
      workflowKey: "wf-child" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-2026-01-01T00-00-00-000Z" as never,
    };
    let requestId = "";
    act(() => {
      requestId = useUiStore.getState().requestRunViewLoad(deletedRun, []);
    });
    vi.mocked(WebviewLog.error).mockClear();
    vi.mocked(WebviewLog.info).mockClear();

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_ACTION_FAILED, {
        action: "load run",
        error: RUN_UNAVAILABLE_NOTICES.RUN,
        requestId,
        reason: WORKFLOW_ACTION_FAILURE_REASONS.RUN_UNAVAILABLE,
      });
    });

    const ui = useUiStore.getState();
    expect(ui.pendingRunViewRequestId).toBeNull();
    expect(ui.displayedViewAddress).toEqual(parentAddress);
    expect(WebviewLog.error).not.toHaveBeenCalled();
    expect(WebviewLog.info).toHaveBeenCalledWith(
      `[Toast] ${RUN_UNAVAILABLE_NOTICES.RUN}`
    );
  });

  it("stops addressing the previous workflow when a new one is selected", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "previous-workflow" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      displayedDefinitionRevision: 5,
      displayedDescriptorRevision: 6,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "New Workflow",
        workflowName: "New Workflow",
        steps: [],
      });
    });

    expect(useUiStore.getState().displayedViewAddress).toBeNull();
    expect(useUiStore.getState().displayedDefinitionRevision).toBeNull();
    expect(useUiStore.getState().displayedDescriptorRevision).toBeNull();
  });
});

describe("WORKFLOW_ACTION_FAILED feedback host routing", () => {
  it.each([
    ["panel", false, 0],
    ["standalone", true, 1],
  ] as const)(
    "%s mode produces the expected toast count",
    async (_host, standalone, expectedToastCount) => {
      vi.resetModules();
      window.__ctrlyokeStandalone = standalone;

      try {
        const [{ createMessageHandlers }, { useUiStore }] = await Promise.all([
          import("@messaging/inboundMessageRouter"),
          import("@store/uiStore"),
        ]);
        useUiStore.getState().resetUi();
        vi.mocked(window.vscodeApi?.postMessage ?? vi.fn()).mockClear();

        act(() => {
          createMessageHandlers()[MESSAGE_TYPES.WORKFLOW_ACTION_FAILED]({
            action: "save workflow",
            error: "The file is read-only.",
          });
        });

        expect(useUiStore.getState().toastQueue).toHaveLength(
          expectedToastCount
        );
        if (!standalone) {
          expect(window.vscodeApi?.postMessage).toHaveBeenCalledWith({
            type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
            severity: USER_FEEDBACK_SEVERITY.ERROR,
            message: "Failed to save workflow: The file is read-only.",
          });
        }
      } finally {
        window.__ctrlyokeStandalone = false;
      }
    }
  );
});

describe("WORKTREE_MANAGEMENT_ACTION_RESULT error feedback", () => {
  it("surfaces scoped worktree errors through the host-aware feedback path", async () => {
    vi.resetModules();
    window.__ctrlyokeStandalone = true;

    try {
      const [{ createMessageHandlers }, { useUiStore }] = await Promise.all([
        import("@messaging/inboundMessageRouter"),
        import("@store/uiStore"),
      ]);
      useUiStore.getState().resetUi();

      act(() => {
        createMessageHandlers()[
          MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT
        ]({
          success: false,
          message: "Worktree action failed.",
          error: "Worktree action failed.",
        });
      });

      expect(useUiStore.getState().toastQueue).toHaveLength(1);
      expect(useUiStore.getState().toastQueue[0]).toMatchObject({
        message: "Worktree action failed.",
        severity: USER_FEEDBACK_SEVERITY.ERROR,
      });
    } finally {
      window.__ctrlyokeStandalone = false;
    }
  });
});

describe("SUFFIX_EDIT_CONFIRMATION_REQUIRED", () => {
  const address = {
    workflowKey: "workflow-a" as never,
    kind: "run" as const,
    runRef: "run-2026-07-20T10-30-00-000Z" as never,
  };

  it("stores the pending confirmation so the UI can render its own modal", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED, {
        action: "discardContinuation",
        address,
        expectedDefinitionRevision: 3,
        expectedDescriptorRevision: 5,
      });
    });

    expect(useUiStore.getState().suffixEditConfirmation).toEqual({
      action: "discardContinuation",
      address,
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 5,
    });
  });

  it("resends the action with confirmEditedSuffix instead of showing the modal when the setting is off", () => {
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        confirmContinuationDiscardOperations: false,
      },
    }));
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();

    try {
      renderHook(() => useInboundMessageRouter());

      act(() => {
        dispatch(MESSAGE_TYPES.SUFFIX_EDIT_CONFIRMATION_REQUIRED, {
          action: "startNewRunInstead",
          address,
          expectedDefinitionRevision: 3,
          expectedDescriptorRevision: 5,
        });
      });

      expect(postMessageMock).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
        address,
        expectedDefinitionRevision: 3,
        expectedDescriptorRevision: 5,
        confirmEditedSuffix: true,
      });
      expect(useUiStore.getState().suffixEditConfirmation).toBeNull();
    } finally {
      // globalSettings is not part of resetSettings()'s reset scope (it stays
      // global on purpose), so this test must restore it itself to avoid
      // leaking into tests that run later in this file.
      useSettingsStore.setState((state) => ({
        globalSettings: {
          ...state.globalSettings,
          confirmContinuationDiscardOperations: true,
        },
      }));
    }
  });
});

describe("history search messages", () => {
  it("ignores pages whose listing scope has been superseded", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setHistorySearchQuery("needle");
    useUiStore.getState().setHistorySearchListingId("active-listing");
    useUiStore.getState().setHistorySearchResults([], true);

    act(() => {
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_RESULTS, {
        query: "needle",
        listingId: "stale-listing",
        results: [],
        offset: 50,
        totalCount: 100,
        countState: "exact",
        hasMore: false,
      });
    });

    expect(useUiStore.getState().historySearchResults).toEqual([]);
    expect(useUiStore.getState().historySearchLoading).toBe(true);
  });

  it("opens the history search drawer when requested", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.OPEN_HISTORY_SEARCH);
    });

    expect(useUiStore.getState().isHistorySearchOpen).toBe(true);
  });

  it("clears the loading state when a regex times out", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useUiStore.getState().setHistorySearchQuery("(a+)+$");
      useUiStore.getState().setHistorySearchRegex(true);
      useUiStore.getState().setHistorySearchResults([], true);
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_ERROR, {
        query: "(a+)+$",
        regex: true,
        code: SEARCH_HISTORY_ERROR_CODES.REGEX_TIMEOUT,
        pattern: "(a+)+$",
        message: "Regex timed out",
      });
    });

    expect(useUiStore.getState().historySearchLoading).toBe(false);
    expect(useUiStore.getState().historySearchError).toBe("Regex timed out");
  });

  it("applies matching search results and ignores stale queries", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useUiStore.getState().setHistorySearchQuery("needle");
      useUiStore.getState().setHistorySearchListingId("matching-listing");
      useUiStore.getState().setHistorySearchResults([], true);
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_RESULTS, {
        query: "needle",
        listingId: "matching-listing",
        results: [
          {
            workflowKey: "wf-1" as never,
            runRef: "run-2026-07-20T10-30-00-000Z" as never,
            workflowName: "Search Workflow",
            runId: 3,
            startedAt: 1000,
            executionState: EXECUTION_STATES.COMPLETED,
            target: { kind: "queue", stepIndex: 0 },
            eventKind: "response",
            matchField: "content",
            matchSnippet: "needle found here",
            matchContext: "Prompt 1",
          },
        ],
        hasMore: false,
      });
    });

    expect(useUiStore.getState().historySearchResults).toHaveLength(1);
    expect(useUiStore.getState().historySearchLoading).toBe(false);

    act(() => {
      useUiStore.getState().setHistorySearchQuery("fresh");
      useUiStore.getState().setHistorySearchResults([], true);
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_RESULTS, {
        query: "stale",
        results: [
          {
            workflowKey: "wf-2" as never,
            runRef: "run-2026-07-20T10-31-00-000Z" as never,
            workflowName: "Stale Workflow",
            runId: 4,
            startedAt: 2000,
            executionState: EXECUTION_STATES.COMPLETED,
            target: { kind: "queue", stepIndex: 1 },
            eventKind: "prompt",
            matchField: "content",
            matchSnippet: "stale result",
            matchContext: "Prompt 2",
          },
        ],
        hasMore: false,
      });
    });

    expect(useUiStore.getState().historySearchResults).toEqual([]);
    expect(useUiStore.getState().historySearchLoading).toBe(true);
  });

  it("applies results for a query typed with surrounding whitespace", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      // The store holds the raw input value; the request (and the response
      // echoing it back) carries the trimmed query. Comparing them untrimmed
      // dropped every response and left the drawer spinning forever.
      useUiStore.getState().setHistorySearchQuery("needle ");
      useUiStore.getState().setHistorySearchListingId("trimmed-listing");
      useUiStore.getState().setHistorySearchResults([], true);
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_RESULTS, {
        query: "needle",
        listingId: "trimmed-listing",
        results: [
          {
            workflowKey: "wf-3" as never,
            runRef: "run-2026-07-20T10-32-00-000Z" as never,
            workflowName: "Trimmed Workflow",
            runId: 5,
            startedAt: 3000,
            executionState: EXECUTION_STATES.COMPLETED,
            target: { kind: "queue", stepIndex: 0 },
            eventKind: "response",
            matchField: "content",
            matchSnippet: "needle found here",
            matchContext: "Prompt 1",
          },
        ],
        hasMore: false,
      });
    });

    expect(useUiStore.getState().historySearchResults).toHaveLength(1);
    expect(useUiStore.getState().historySearchLoading).toBe(false);
  });

  it("applies partial results mid-scan without clearing the loading state", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useUiStore.getState().setHistorySearchQuery("needle");
      useUiStore.getState().setHistorySearchListingId("partial-listing");
      useUiStore
        .getState()
        .setHistorySearchResults([], true, { totalCount: 0 });
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_PARTIAL_RESULTS, {
        query: "needle",
        listingId: "partial-listing",
        results: [
          {
            workflowKey: "wf-1" as never,
            runRef: "run-2026-07-20T10-30-00-000Z" as never,
            workflowName: "Search Workflow",
            runId: 3,
            startedAt: 1000,
            executionState: EXECUTION_STATES.COMPLETED,
            target: { kind: "queue", stepIndex: 0 },
            eventKind: "response",
            matchField: "content",
            matchSnippet: "needle found here",
            matchContext: "Prompt 1",
          },
        ],
        offset: 0,
        totalCount: 1,
        countState: "atLeast",
        hasMore: true,
      });
    });

    // A push mid-scan must land — rows are meant to appear as they're found —
    // but must not signal completion, since the scan it came from is still
    // running and more may still arrive.
    expect(useUiStore.getState().historySearchResults).toHaveLength(1);
    expect(useUiStore.getState().historySearchTotalCount).toBe(1);
    expect(useUiStore.getState().historySearchCountState).toBe("atLeast");
    expect(useUiStore.getState().historySearchLoading).toBe(true);
  });

  it("discards a partial push for a query the user has since moved on from", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useUiStore.getState().setHistorySearchQuery("fresh");
      useUiStore
        .getState()
        .setHistorySearchResults([], true, { totalCount: 0 });
      dispatch(MESSAGE_TYPES.SEARCH_HISTORY_PARTIAL_RESULTS, {
        query: "stale",
        results: [
          {
            workflowKey: "wf-2" as never,
            runRef: "run-2026-07-20T10-31-00-000Z" as never,
            workflowName: "Stale Workflow",
            runId: 4,
            startedAt: 2000,
            executionState: EXECUTION_STATES.COMPLETED,
            target: { kind: "queue", stepIndex: 1 },
            eventKind: "prompt",
            matchField: "content",
            matchSnippet: "stale result",
            matchContext: "Prompt 2",
          },
        ],
        offset: 0,
        totalCount: 1,
        countState: "atLeast",
        hasMore: true,
      });
    });

    // The now-superseded query's own scan is still producing pushes when the
    // new query starts; none of them may land on top of the fresh, empty
    // listing the new query starts from.
    expect(useUiStore.getState().historySearchResults).toEqual([]);
    expect(useUiStore.getState().historySearchTotalCount).toBe(0);
  });
});

describe("undo record update messages", () => {
  it("applies only updates addressed to the applied workflow and run", () => {
    const runAddress = {
      workflowKey: "workflow-a" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-a" as never,
    };
    useUiStore.setState({
      displayedViewAddress: runAddress,
      appliedViewAddress: runAddress,
    });
    const setUndoRecord = vi.spyOn(
      useWorkflowStore.getState(),
      "setUndoRecord"
    );
    const updateHistoryStepUndoRecord = vi.spyOn(
      useWorkflowStore.getState(),
      "updateHistoryStepUndoRecord"
    );
    const message = {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      undoRecord: { appliedAt: 1, restoredFiles: [], redoInstructions: [] },
    };

    act(() => {
      const handler =
        createMessageHandlers(false)[MESSAGE_TYPES.UNDO_RECORD_UPDATED];
      handler({
        type: MESSAGE_TYPES.UNDO_RECORD_UPDATED,
        ...message,
        workflowKey: "workflow-b",
        runRef: "run-a",
      });
      handler({
        type: MESSAGE_TYPES.UNDO_RECORD_UPDATED,
        ...message,
        workflowKey: "workflow-a",
        runRef: "run-b",
      });
      handler({
        type: MESSAGE_TYPES.UNDO_RECORD_UPDATED,
        ...message,
        workflowKey: "workflow-a",
        runRef: "run-a",
      });
    });

    expect(setUndoRecord).toHaveBeenCalledTimes(1);
    expect(updateHistoryStepUndoRecord).toHaveBeenCalledTimes(1);
    setUndoRecord.mockRestore();
    updateHistoryStepUndoRecord.mockRestore();
  });
});

describe("active workflow summaries", () => {
  it("updates recent rows but keeps an older displayed run isolated from live summaries", () => {
    renderHook(() => useInboundMessageRouter());
    const olderRunRef = "run-2026-07-20T12-00-00-000Z" as never;
    const executingRunRef = "run-2026-07-20T13-00-00-000Z" as never;
    useUiStore.setState({
      activeWorkflowId: "instance-1",
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: olderRunRef,
      },
      executionRunRef: executingRunRef,
      recentWorkflows: [
        {
          address: {
            workflowKey: "workflow-1" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: olderRunRef,
          },
          workflowName: "Workflow",
          executionState: EXECUTION_STATES.COMPLETED,
          totalSteps: 2,
        },
      ],
      runSummaries: [
        {
          workflowKey: "workflow-1",
          runRef: olderRunRef,
          runDirectory: "/runs/1",
          runId: 1,
          startedAt: 0,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 2,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        } as never,
      ],
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt("Step 1"), makePrompt("Step 2")],
      currentStep: 1,
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.COMPLETED);

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_SUMMARY_UPDATED, {
        summary: {
          id: "instance-1",
          workflowKey: "workflow-1",
          workflowName: "Workflow",
          filePath: "wf.yaml",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 5,
        },
      });
    });

    expect(useWorkflowStore.getState()).toMatchObject({
      currentStep: 1,
      totalSteps: 2,
      executionState: EXECUTION_STATES.COMPLETED,
    });
    expect(useUiStore.getState().displayedViewAddress).toMatchObject({
      runRef: olderRunRef,
    });
    expect(useUiStore.getState().executionRunRef).toBe(executingRunRef);
    expect(useUiStore.getState().runSummaries[0]?.executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
    expect(useUiStore.getState().recentWorkflows[0]?.executionState).toBe(
      EXECUTION_STATES.RUNNING
    );

    useUiStore.getState().markExecutionRunStarted();
    expect(useUiStore.getState().executionRunRef).toBe(executingRunRef);
    expect(useUiStore.getState().runSummaries[0]?.executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );

    act(() => {
      dispatch(MESSAGE_TYPES.STEP_STATUS_CHANGED, {
        workflowId: "instance-1",
        stepIndex: 0,
        status: { state: STEP_STATUS.RUNNING },
      });
    });
    expect(useWorkflowStore.getState().steps[0]?.status).toBe(
      STEP_STATUS.PENDING
    );
  });

  it("accepts a workflow binding while the displayed run's execution is unknown", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      activeWorkflowId: null,
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-20T12-00-00-000Z" as never,
      },
      executionRunRef: null,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "instance-1",
      });
    });

    expect(useUiStore.getState().activeWorkflowId).toBe("instance-1");
  });

  it("ignores live workflow messages while viewing a known different run", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      activeWorkflowId: null,
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-20T12-00-00-000Z" as never,
      },
      executionRunRef: "run-2026-07-20T13-00-00-000Z",
    });

    act(() => {
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "instance-1",
      });
    });

    expect(useUiStore.getState().activeWorkflowId).toBeNull();
  });

  it("keeps live output isolated between hosted tabs with different selected runs", () => {
    renderHook(() => useInboundMessageRouter());
    const executingRunRef = "run-2026-07-20T13-00-00-000Z" as never;
    const historicalRunRef = "run-2026-07-20T12-00-00-000Z" as never;
    useUiStore.setState({
      activeWorkflowId: "instance-1",
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: historicalRunRef,
      },
      executionRunRef: executingRunRef,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CLI_STREAMING_CHUNK, {
        workflowId: "instance-1",
        stepIndex: 0,
        chunk: "historical tab must not receive this",
      });
    });
    expect(useWorkflowStore.getState().streamingChunks).toEqual({});

    // The same live update is accepted by the other hosted tab, which is
    // selected on the executing address.
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: executingRunRef,
      },
    });
    act(() => {
      dispatch(MESSAGE_TYPES.CLI_STREAMING_CHUNK, {
        workflowId: "instance-1",
        stepIndex: 0,
        chunk: "executing tab receives this",
      });
    });
    expect(useWorkflowStore.getState().streamingChunks).toEqual({
      "queue:0:run:0:attempt:0:prompt:text": "executing tab receives this",
    });
  });

  it("keeps pausing workflows in loadedWorkflows", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOWS_LIST, {
        workflows: [
          {
            id: "wf-pausing",
            workflowName: "Pausing workflow",
            filePath: "C:\\wf-pausing.ctrlyoke.json",
            executionState: EXECUTION_STATES.PAUSING,
            currentStep: 1,
            totalSteps: 3,
          },
          {
            id: "wf-complete",
            workflowName: "Completed workflow",
            filePath: "C:\\wf-complete.ctrlyoke.json",
            executionState: EXECUTION_STATES.COMPLETED,
            currentStep: 3,
            totalSteps: 3,
          },
        ],
      });
    });

    expect(useUiStore.getState().loadedWorkflows.map((w) => w.id)).toEqual([
      "wf-pausing",
    ]);
  });

  it("upserts pausing workflow summary updates into loadedWorkflows", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_SUMMARY_UPDATED, {
        summary: {
          id: "wf-pausing",
          workflowName: "Pausing workflow",
          filePath: "C:\\wf-pausing.ctrlyoke.json",
          executionState: EXECUTION_STATES.PAUSING,
          currentStep: 1,
          totalSteps: 3,
        },
      });
    });

    expect(useUiStore.getState().loadedWorkflows.map((w) => w.id)).toEqual([
      "wf-pausing",
    ]);
    expect(useUiStore.getState().loadedWorkflows[0]?.executionState).toBe(
      EXECUTION_STATES.PAUSING
    );
  });

  it("inside an inline workflow, the parent's summary updates the lists but not the inline step panel", () => {
    renderHook(() => useInboundMessageRouter());
    act(() => {
      useUiStore.setState({
        activeWorkflowId: "wf-parent",
        inlineFrames: [
          {
            depth: 1,
            address: null,
            committed: true,
            label: "Step 2",
            summary: "Inline workflow",
          },
        ],
      });
      useWorkflowStore.getState().setTotalSteps(1);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_SUMMARY_UPDATED, {
        summary: {
          id: "wf-parent",
          workflowName: "Parent",
          filePath: "C:\\parent.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
        },
      });
    });

    expect(useWorkflowStore.getState().totalSteps).toBe(1);
    expect(useUiStore.getState().loadedWorkflows.map((w) => w.id)).toContain(
      "wf-parent"
    );
  });

  it("patches the matching recent-workflow row's state in place so the dropdown doesn't need a reopen", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      useUiStore.getState().setRecentWorkflows([
        {
          address: {
            workflowKey: "wf-recent" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2026-07-20T10-30-00-000Z" as never,
          },
          workflowName: "Recent workflow",
          executionState: EXECUTION_STATES.RUNNING,
          totalSteps: 3,
        },
      ]);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.WORKFLOW_SUMMARY_UPDATED, {
        summary: {
          id: "instance-recent",
          workflowKey: "wf-recent",
          workflowName: "Recent workflow",
          filePath: "C:\\wf-recent.ctrlyoke.json",
          executionState: EXECUTION_STATES.COMPLETED,
          currentStep: 3,
          totalSteps: 3,
        },
      });
    });

    expect(useUiStore.getState().recentWorkflows[0]?.executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
  });
});

// ---------------------------------------------------------------------------
// PROGRESS_UPDATE
// ---------------------------------------------------------------------------

describe("PROGRESS_UPDATE", () => {
  it("updates currentStep and totalSteps", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.PROGRESS_UPDATE, { current: 2, total: 5 });
    });

    expect(useWorkflowStore.getState().currentStep).toBe(2);
    expect(useWorkflowStore.getState().totalSteps).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// STEP_STATUS_CHANGED
// ---------------------------------------------------------------------------

describe("STEP_STATUS_CHANGED", () => {
  it("updates the status of the targeted step only", () => {
    // Load a workflow first so prompts array is populated
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [
          makePrompt("Step 0"),
          makePrompt("Step 1"),
          makePrompt("Step 2"),
        ],
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.STEP_STATUS_CHANGED, {
        stepIndex: 1,
        status: { state: STEP_STATUS.COMPLETED },
      });
    });

    const prompts = useWorkflowStore.getState().steps;
    expect((prompts[0] as any).status).toBe(STEP_STATUS.PENDING);
    expect((prompts[1] as any).status).toBe(STEP_STATUS.COMPLETED);
    expect((prompts[2] as any).status).toBe(STEP_STATUS.PENDING);
  });

  it("accepts a plain string status (not wrapped in state object)", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0")],
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.STEP_STATUS_CHANGED, {
        stepIndex: 0,
        status: STEP_STATUS.RUNNING,
      });
    });

    expect((useWorkflowStore.getState().steps[0] as any).status).toBe(
      STEP_STATUS.RUNNING
    );
  });
});

// ---------------------------------------------------------------------------
// CONTEXT_WINDOW_UPDATE
// ---------------------------------------------------------------------------

describe("CONTEXT_WINDOW_UPDATE", () => {
  it("clears stopped live context when execution starts fresh", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      useWorkflowStore.getState().setCurrentStep(0);
      dispatch(MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE, {
        stepIndex: 0,
        used: 150000,
        size: 200000,
      });
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.STOPPED,
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        fileName: "wf.yaml",
        totalSteps: 2,
      });
    });

    expect(useWorkflowStore.getState().liveContextWindow[0]).toBeUndefined();
  });

  it("stores live context for the currently running step", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      useWorkflowStore.getState().setCurrentStep(1);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE, {
        stepIndex: 1,
        used: 152797,
        size: 200000,
      });
    });

    expect(useWorkflowStore.getState().liveContextWindow[1]).toEqual({
      used: 152797,
      size: 200000,
    });
  });

  it("stores live context for an active step after the group join index", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      useWorkflowStore.getState().setCurrentStep(0);
      useWorkflowStore.getState().setStepStatus(1, STEP_STATUS.RUNNING);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE, {
        stepIndex: 1,
        used: 100000,
        size: 200000,
      });
    });

    expect(useWorkflowStore.getState().liveContextWindow[1]).toEqual({
      used: 100000,
      size: 200000,
    });
  });

  it("ignores late live context for a completed step", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      useWorkflowStore.getState().setCurrentStep(1);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE, {
        stepIndex: 1,
        used: 66000,
        size: 200000,
      });
      dispatch(MESSAGE_TYPES.STEP_STATUS_CHANGED, {
        stepIndex: 1,
        status: STEP_STATUS.COMPLETED,
      });
      dispatch(MESSAGE_TYPES.CLI_OUTPUT, {
        stepIndex: 1,
        output: {
          response: "done",
          tokens: {
            contextWindowUsed: 152797,
            contextWindowSize: 200000,
          },
        },
      });
      dispatch(MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE, {
        stepIndex: 1,
        used: 66000,
        size: 200000,
      });
    });

    const store = useWorkflowStore.getState();
    expect(store.liveContextWindow[1]).toBeUndefined();
    expect(getExecutionRuntime(store.steps[1])?.contextWindowUsed).toBe(152797);
    expect(getExecutionRuntime(store.steps[1])?.contextWindowSize).toBe(200000);
  });

  it("keeps the previous step live context until durable tokens arrive", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [
          makePrompt("Step 0"),
          makePrompt("Step 1"),
          makePrompt("Step 2"),
        ],
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      useWorkflowStore.getState().setCurrentStep(1);
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CONTEXT_WINDOW_UPDATE, {
        stepIndex: 1,
        used: 152797,
        size: 200000,
      });
      dispatch(MESSAGE_TYPES.STEP_STATUS_CHANGED, {
        stepIndex: 1,
        status: STEP_STATUS.COMPLETED,
      });
      useWorkflowStore.getState().setCurrentStep(2);
    });

    expect(useWorkflowStore.getState().liveContextWindow[1]).toEqual({
      used: 152797,
      size: 200000,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CLI_OUTPUT, {
        stepIndex: 1,
        output: {
          response: "done",
          tokens: {
            contextWindowUsed: 152797,
            contextWindowSize: 200000,
          },
        },
      });
    });

    const store = useWorkflowStore.getState();
    expect(store.liveContextWindow[1]).toBeUndefined();
    expect(getExecutionRuntime(store.steps[1])?.contextWindowUsed).toBe(152797);
    expect(getExecutionRuntime(store.steps[1])?.contextWindowSize).toBe(200000);
  });

  it("stores live context for the active final-step pass and ignores terminal updates", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0")],
        finalStep: makePrompt("Final step"),
      });
      useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
      dispatch(MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED, {
        status: STEP_STATUS.RUNNING,
        loopCount: 0,
        phase: FINAL_STEP_PHASES.FINAL_STEP,
      });
      dispatch(MESSAGE_TYPES.FINAL_STEP_CONTEXT_WINDOW_UPDATE, {
        loopIndex: 0,
        used: 90000,
        size: 200000,
      });
    });

    expect(useWorkflowStore.getState().liveFinalStepContextWindow[0]).toEqual({
      used: 90000,
      size: 200000,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED, {
        status: STEP_STATUS.COMPLETED,
        loopCount: 0,
        phase: FINAL_STEP_PHASES.FINAL_STEP,
      });
      dispatch(MESSAGE_TYPES.FINAL_STEP_CONTEXT_WINDOW_UPDATE, {
        loopIndex: 0,
        used: 110000,
        size: 200000,
      });
    });

    expect(useWorkflowStore.getState().liveFinalStepContextWindow[0]).toEqual({
      used: 90000,
      size: 200000,
    });
  });
});

// ---------------------------------------------------------------------------
// RETRY_ATTEMPT_CHANGED
// ---------------------------------------------------------------------------

describe("RETRY_ATTEMPT_CHANGED", () => {
  it("stores retry state in workflowStore", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.RETRY_ATTEMPT_CHANGED, {
        stepIndex: 0,
        currentRetry: 1,
        maxRetries: 3,
      });
    });

    expect(useWorkflowStore.getState().retryStates[0]).toEqual({
      currentRetry: 1,
      maxRetries: 3,
    });
  });
});

// ---------------------------------------------------------------------------
// STEPS_EXTENDED — dynamic queue extension
// ---------------------------------------------------------------------------

describe("STEPS_EXTENDED", () => {
  it("records one bulk enable as one undo entry and restores every step", () => {
    renderHook(() => useInboundMessageRouter());
    const initial = [
      makePrompt("first"),
      makePrompt("second", { enabled: false }),
      makePrompt("third", { enabled: false }),
    ];
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: initial,
      });
    });
    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: initial.map((step) => ({ ...step, enabled: true })),
      });
    });

    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(1);
    act(() => useWorkflowStore.temporal.getState().undo());
    expect(
      useWorkflowStore.getState().steps.map((step) => step.enabled)
    ).toEqual([undefined, false, false]);
  });

  it("adopts the appended definition revision before execution completes", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-key" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-ref" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 7,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
        definitionRevision: 3,
      });
    });

    expect(useUiStore.getState().displayedDefinitionRevision).toBe(3);
    expect(getWorkflowDefinitionMutation()).toMatchObject({
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 7,
    });
  });

  it("does not regress the definition revision on a duplicate stale update", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({ displayedDefinitionRevision: 3 });

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [makePrompt("Step 0")],
        definitionRevision: 2,
      });
    });

    expect(useUiStore.getState().displayedDefinitionRevision).toBe(3);
  });

  it("extends the prompts array", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [
          makePrompt("Step 0"),
          makePrompt("Step 1"),
          makePrompt("Step 2"),
        ],
      });
    });

    expect(useWorkflowStore.getState().steps).toHaveLength(3);
    expect((useWorkflowStore.getState().steps[2] as any).prompt).toBe("Step 2");
  });

  it("preserves existing prompt statuses", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
    });

    // Mark step 0 as completed
    act(() => {
      dispatch(MESSAGE_TYPES.STEP_STATUS_CHANGED, {
        stepIndex: 0,
        status: { state: STEP_STATUS.COMPLETED },
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [
          makePrompt("Step 0"),
          makePrompt("Step 1"),
          makePrompt("Step 2"),
        ],
      });
    });

    expect((useWorkflowStore.getState().steps[0] as any).status).toBe(
      STEP_STATUS.COMPLETED
    );
  });

  it("keeps multi-selection across runtime-only STEPS_EXTENDED updates", () => {
    renderHook(() => useInboundMessageRouter());
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0"), makePrompt("Step 1")],
      });
    });
    useEditorStore.getState().selectAllSteps();

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [
          { ...makePrompt("Step 0"), _runtime: { sessionId: "session-0" } },
          makePrompt("Step 1"),
        ],
      });
    });

    expect(useEditorStore.getState().multiSelection?.indices).toEqual([0, 1]);
  });

  it("records a step insert that arrives alongside a piggybacked executionState", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("first")],
      });
    });
    useWorkflowStore.temporal.getState().clear();

    // A clipboard paste echoes through STEPS_EXTENDED carrying the current
    // executionState. Carrying that field must not make the edit un-undoable:
    // `getAuthoritativeExecutionState()` is always defined, so treating it as
    // a "runtime echo" marker silently disables undo for real user edits.
    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [makePrompt("first"), makePrompt("pasted")],
        executionState: EXECUTION_STATES.IDLE,
      });
    });

    expect(useWorkflowStore.getState().steps).toHaveLength(2);
    expect(
      useWorkflowStore.temporal.getState().pastStates.length
    ).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// REORDER_PROMPTS_CONFIRMED
// ---------------------------------------------------------------------------

describe("REORDER_PROMPTS_CONFIRMED", () => {
  function loadTwoSteps() {
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("first"), makePrompt("second")],
        parallelGroups: [],
      });
    });
    useWorkflowStore.temporal.getState().clear();
  }

  it("records one undo entry for a drag that reorders steps", () => {
    renderHook(() => useInboundMessageRouter());
    loadTwoSteps();

    act(() => {
      dispatch(MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED, {
        steps: [makePrompt("second"), makePrompt("first")],
        parallelGroups: [],
      });
    });

    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(1);
  });

  // Dragging the last member of a parallel group down one slot leaves the step
  // order untouched and changes only the group's membership. Applying the two
  // halves through separate setters (with the group half paused to avoid
  // double-recording) left that gesture with no undo entry at all.
  it("records an undo entry for a drag that only changes group membership", () => {
    renderHook(() => useInboundMessageRouter());
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("first"), makePrompt("second")],
        parallelGroups: [
          { id: "g1", startIndex: 0, endIndex: 1, failFast: true },
        ],
      });
    });
    useWorkflowStore.temporal.getState().clear();

    act(() => {
      dispatch(MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED, {
        steps: [makePrompt("first"), makePrompt("second")],
        parallelGroups: [],
      });
    });

    expect(useWorkflowStore.getState().parallelGroups).toHaveLength(0);
    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(1);
  });

  // The reorder's new steps arrive here rather than in a snapshot, so the
  // applied head has to move with them — otherwise the invalidation snapshot
  // that follows the write is read as a view change and clears the entry
  // above right back out again.
  it("adopts the revision the reorder write produced", () => {
    renderHook(() => useInboundMessageRouter());
    loadTwoSteps();
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-reorder" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-23T13-00-00-000Z" as never,
      },
      appliedDefinitionRevision: 4,
      displayedDefinitionRevision: 4,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED, {
        steps: [makePrompt("second"), makePrompt("first")],
        parallelGroups: [],
        definitionRevision: 5,
      });
    });

    expect(useUiStore.getState().appliedDefinitionRevision).toBe(5);
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// PROMPT_DELETED
// ---------------------------------------------------------------------------

describe("PROMPT_DELETED", () => {
  // Same reason as the reorder above: the delete's new steps arrive here
  // rather than in a snapshot, so the invalidation snapshot that follows the
  // run-addressed write has to be recognisable as a replay — otherwise it
  // clears live runtime state the persisted history cannot restore.
  it("adopts the revision the delete write produced", () => {
    renderHook(() => useInboundMessageRouter());
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("first"), makePrompt("second")],
      });
    });
    useUiStore.setState({
      activeWorkflowId: "wf-delete",
      displayedViewAddress: {
        workflowKey: "wf-delete" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-23T14-00-00-000Z" as never,
      },
      appliedDefinitionRevision: 7,
      displayedDefinitionRevision: 7,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.PROMPT_DELETED, {
        workflowId: "wf-delete",
        fileName: "wf.yaml",
        steps: [makePrompt("first")],
        definitionRevision: 8,
      });
    });

    expect(useWorkflowStore.getState().steps).toHaveLength(1);
    expect(useUiStore.getState().appliedDefinitionRevision).toBe(8);
  });

  it("records one bulk delete as one undo entry and restores every deleted step", () => {
    renderHook(() => useInboundMessageRouter());
    const initial = [
      makePrompt("first"),
      makePrompt("second"),
      makePrompt("third"),
    ];
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: initial,
      });
    });
    act(() => {
      dispatch(MESSAGE_TYPES.PROMPT_DELETED, {
        fileName: "wf.yaml",
        steps: [],
      });
    });

    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(1);
    act(() => useWorkflowStore.temporal.getState().undo());
    expect(
      useWorkflowStore
        .getState()
        .steps.map((step) => (step as PromptStep).prompt)
    ).toEqual(["first", "second", "third"]);
  });

  it("ignores a delete for another workflow without adopting its revision", () => {
    renderHook(() => useInboundMessageRouter());
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "active.yaml",
        steps: [makePrompt("active-1"), makePrompt("active-2")],
      });
    });
    useUiStore.setState({
      activeWorkflowId: "wf-active",
      appliedDefinitionRevision: 3,
      displayedDefinitionRevision: 3,
    });
    const priorSteps = useWorkflowStore.getState().steps;

    act(() => {
      dispatch(MESSAGE_TYPES.PROMPT_DELETED, {
        workflowId: "wf-other",
        fileName: "other.yaml",
        steps: [makePrompt("other")],
        definitionRevision: 99,
      });
    });

    expect(useWorkflowStore.getState().steps).toEqual(priorSteps);
    expect(useWorkflowStore.getState().fileName).toBe("active.yaml");
    expect(useUiStore.getState().appliedDefinitionRevision).toBe(3);
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(3);
  });
});

describe("editor targets when the step list changes", () => {
  const initialSteps = ["first", "second", "third", "fourth"].map((prompt) =>
    makePrompt(prompt)
  );

  function loadInitialSteps(): void {
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: initialSteps,
      });
    });
  }

  it.each([
    { deletedIndex: 0, expectedIndex: 1 },
    { deletedIndex: 2, expectedIndex: null },
    { deletedIndex: 3, expectedIndex: 2 },
  ])(
    "keeps or cancels the selected draft when deleting index $deletedIndex",
    ({ deletedIndex, expectedIndex }) => {
      renderHook(() => useInboundMessageRouter());
      loadInitialSteps();
      useEditorStore.getState().enterEditMode(2, initialSteps[2]);
      useEditorStore.getState().setPromptText("unsaved third-step draft");

      act(() => {
        dispatch(MESSAGE_TYPES.PROMPT_DELETED, {
          fileName: "wf.yaml",
          steps: initialSteps.filter((_, index) => index !== deletedIndex),
        });
      });

      if (expectedIndex === null) {
        expect(useEditorStore.getState().selectionTarget.kind).toBe(
          "newPrompt"
        );
        expect(useEditorStore.getState().pendingEdits).toEqual({});
      } else {
        expect(useEditorStore.getState().selectionTarget).toEqual({
          kind: FINAL_STEP_PHASES.QUEUE,
          index: expectedIndex,
        });
        expect(useEditorStore.getState().promptText).toBe(
          "unsaved third-step draft"
        );
      }
    }
  );

  it("remaps active and cached drafts when a step is inserted", () => {
    renderHook(() => useInboundMessageRouter());
    loadInitialSteps();
    const editor = useEditorStore.getState();
    editor.enterEditMode(1, initialSteps[1]);
    editor.setPromptText("unsaved second-step draft");
    editor.enterEditMode(2, initialSteps[2]);
    editor.setPromptText("unsaved third-step draft");

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [
          initialSteps[0],
          makePrompt("inserted"),
          initialSteps[1],
          initialSteps[2],
          initialSteps[3],
        ],
      });
    });

    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 3,
    });
    expect(useEditorStore.getState().promptText).toBe(
      "unsaved third-step draft"
    );
    expect(useEditorStore.getState().pendingEdits["queue:2"]?.promptText).toBe(
      "unsaved second-step draft"
    );
    useEditorStore.getState().enterEditMode(2, initialSteps[1]);
    expect(useEditorStore.getState().promptText).toBe(
      "unsaved second-step draft"
    );
  });

  it("follows step identities and cached drafts through a reorder", () => {
    renderHook(() => useInboundMessageRouter());
    loadInitialSteps();
    const editor = useEditorStore.getState();
    editor.enterEditMode(1, initialSteps[1]);
    editor.setPromptText("unsaved second-step draft");
    editor.enterEditMode(2, initialSteps[2]);
    editor.setPromptText("unsaved third-step draft");

    act(() => {
      dispatch(MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED, {
        steps: [
          initialSteps[2],
          initialSteps[0],
          initialSteps[1],
          initialSteps[3],
        ],
      });
    });

    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });
    expect(useEditorStore.getState().promptText).toBe(
      "unsaved third-step draft"
    );
    expect(useEditorStore.getState().pendingEdits["queue:2"]?.promptText).toBe(
      "unsaved second-step draft"
    );
  });
});

describe("workflow-scoped definition pushes", () => {
  it("ignores UPDATE_FINAL_PROMPT for a background workflow", () => {
    renderHook(() => useInboundMessageRouter());
    const activeFinalStep = makePrompt("active final");
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "active.yaml",
        steps: [],
        finalStep: activeFinalStep,
      });
    });
    useUiStore.setState({
      activeWorkflowId: "wf-active",
      displayedDefinitionRevision: 3,
      appliedDefinitionRevision: 3,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.UPDATE_FINAL_PROMPT, {
        workflowId: "wf-background",
        finalStep: makePrompt("background final"),
        definitionRevision: 42,
      });
    });

    expect(useWorkflowStore.getState().finalStep).toEqual(activeFinalStep);
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(3);
    expect(useUiStore.getState().appliedDefinitionRevision).toBe(3);
  });
});

describe("STEP_UNDO_DATA_UPDATED", () => {
  it("ignores undo snapshots from a background workflow", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({ activeWorkflowId: "wf-active" });
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const snapshot = { capturedAt: 1 } as any;

    act(() => {
      dispatch(MESSAGE_TYPES.STEP_UNDO_DATA_UPDATED, {
        workflowId: "wf-background",
        target,
        workspaceSnapshot: snapshot,
      });
    });

    expect(useWorkflowStore.getState().workspaceSnapshots[0]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Definition-revision adoption across every narrow content push
// ---------------------------------------------------------------------------

describe("narrow content pushes adopt their definition revision", () => {
  // Each of these delivers definition content without a snapshot, and each is
  // published from a run-addressed write that pushes a full invalidation right
  // behind it. Missing the adoption makes that invalidation read as a view
  // change, which clears live runtime state and the undo history. Kept as one
  // table so a newly added message is an obvious omission here.
  const pushes: Array<{ type: string; payload: Record<string, unknown> }> = [
    {
      type: MESSAGE_TYPES.STEPS_EXTENDED,
      payload: { steps: [makePrompt("a"), makePrompt("b")] },
    },
    {
      type: MESSAGE_TYPES.STEP_COLOR_UPDATED,
      payload: { indices: [0], color: "#123456" },
    },
    {
      type: MESSAGE_TYPES.REORDER_PROMPTS_CONFIRMED,
      payload: { steps: [makePrompt("b"), makePrompt("a")] },
    },
    {
      type: MESSAGE_TYPES.PROMPT_DELETED,
      payload: { fileName: "wf.yaml", steps: [makePrompt("a")] },
    },
    {
      type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      payload: { finalStep: makePrompt("final") },
    },
    {
      type: MESSAGE_TYPES.WORKFLOW_NAME_UPDATED,
      payload: { workflowName: "Renamed" },
    },
  ];

  it.each(pushes)("$type advances the applied head", ({ type, payload }) => {
    renderHook(() => useInboundMessageRouter());
    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("a")],
      });
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-push" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-23T15-00-00-000Z" as never,
      },
      appliedDefinitionRevision: 11,
      displayedDefinitionRevision: 11,
    });

    act(() => {
      dispatch(type, { ...payload, definitionRevision: 12 });
    });

    expect(useUiStore.getState().appliedDefinitionRevision).toBe(12);
  });
});

// ---------------------------------------------------------------------------
// EXECUTION_STARTED
// ---------------------------------------------------------------------------

describe("EXECUTION_STARTED", () => {
  it("preserves step-zero output published before a continuation start", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useWorkflowStore.getState().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt("Step 1"), makePrompt("Step 2")],
    });
    const setupOutput = {
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      runIndex: 0,
      attemptIndex: 0,
      cliOutput: {
        prompt: "worktree setup",
        response: "setup output",
        elapsed: 1,
        isStreaming: false,
      },
      timestampMs: 1000,
      sequence: 0,
    };
    useWorkflowStore.getState().appendLiveEntry(setupOutput);

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
        isContinuation: true,
        preserveStepCount: 1,
      });
    });

    expect(useWorkflowStore.getState().liveOrderedEntries).toContainEqual(
      setupOutput
    );
  });

  it("syncs executionRunRef and the run's cached summary immediately on a continuation of the displayed run", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useWorkflowStore.getState().loadWorkflow({
      fileName: "wf.yaml",
      steps: [makePrompt("Step 1"), makePrompt("Step 2")],
    });
    const runRef = "run-2026-01-01T00-00-00-000Z" as never;
    // The client is already displaying this run, and its cached summary is
    // still the pre-continuation "completed" snapshot — the state a client
    // is left in immediately after Continue/Append is clicked, before the
    // backend's own run-view refresh (which does not target a client already
    // addressed at this run) arrives.
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-key" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
      executionRunRef: null,
      runSummaries: [
        {
          workflowKey: "wf-key",
          runRef,
          runDirectory: "/runs/1",
          runId: 1,
          startedAt: 0,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        } as never,
      ],
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
        isContinuation: true,
        preserveStepCount: 1,
      });
    });

    const ui = useUiStore.getState();
    expect(ui.executionRunRef).toBe(runRef);
    expect(ui.runSummaries[0]?.executionState).toBe(EXECUTION_STATES.RUNNING);
  });

  it("expands the output section and shows output for headless runs when auto-focus is enabled", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.getState().setOutputCollapsed(true);
    useUiStore
      .getState()
      .setActiveOutputTab("workflow-1", OUTPUT_TABS.TERMINAL);
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", true);

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
        executionMode: "headless",
      });
    });

    expect(useUiStore.getState().outputCollapsed).toBe(false);
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe("output");
  });

  it("leaves the current view alone when headless auto-focus is disabled", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.getState().setOutputCollapsed(true);
    useUiStore
      .getState()
      .setActiveOutputTab("workflow-1", OUTPUT_TABS.TERMINAL);
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", false);

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
        executionMode: "headless",
      });
    });

    expect(useUiStore.getState().outputCollapsed).toBe(true);
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe(
      "terminal"
    );
  });

  it("expands the output section and keeps terminal visible for terminal-reuse runs", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.getState().setOutputCollapsed(true);
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", true);
    useTerminalStore.getState().addSession({
      id: "session-1",
      workflowId: "workflow-1",
      stepName: "Step 1",
      kind: SESSION_KINDS.AI_CLI,
      status: TERMINAL_SESSION_STATUS.COMPLETED,
      isController: true,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
        reusesRunningTerminal: true,
        executionMode: "interactive",
      });
    });

    expect(useUiStore.getState().outputCollapsed).toBe(false);
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe(
      "terminal"
    );
  });

  it("focuses output for headless steps and leaves interactive steps to TERMINAL_STARTED", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", true);

    const dispatchStepStart = (executionMode: "headless" | "interactive") =>
      act(() => {
        dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
          workflowId: "workflow-1",
          fileName: "wf.yaml",
          totalSteps: 3,
          executionMode,
        });
      });

    dispatchStepStart("headless");
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe("output");

    // An interactive step may open with a pre-condition that runs headlessly and
    // can end the step before any PTY exists, so execution start must not move
    // the view to an empty terminal. TERMINAL_STARTED owns that switch.
    dispatchStepStart("interactive");
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe("output");

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        stepIndex: 0,
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        controllerClientId: "controller-1",
      });
    });
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe(
      "terminal"
    );
  });

  it("does not expand or switch the output view for an interactive step that has not spawned a terminal", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.getState().setOutputCollapsed(true);
    useUiStore.getState().setActiveOutputTab("workflow-1", OUTPUT_TABS.OUTPUT);
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", true);

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 1,
        executionMode: "interactive",
      });
    });

    expect(useUiStore.getState().outputCollapsed).toBe(true);
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe("output");
  });

  it("preserves ai-cli sessions during append continuations until TERMINAL_STARTED reconciles them", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useTerminalStore.getState().addSession({
      id: "session-1",
      workflowId: "workflow-1",
      stepName: "Step 1",
      kind: SESSION_KINDS.AI_CLI,
      status: TERMINAL_SESSION_STATUS.COMPLETED,
      isController: true,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
        isContinuation: true,
        preserveStepCount: 1,
      });
    });

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe("session-1");
  });

  it("clears a pending rewind when another viewer continues the run", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.setState({
      pendingRewind: { fromStepIndex: 1, baseDefinitionRevision: 3 },
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 3,
        isContinuation: true,
        preserveStepCount: 1,
      });
    });

    expect(useUiStore.getState().pendingRewind).toBeNull();
  });

  it("clears ai-cli sessions on fresh non-reuse starts", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useTerminalStore.getState().addSession({
      id: "session-1",
      workflowId: "workflow-1",
      stepName: "Step 1",
      kind: SESSION_KINDS.AI_CLI,
      status: TERMINAL_SESSION_STATUS.COMPLETED,
      isController: true,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_STARTED, {
        workflowId: "workflow-1",
        fileName: "wf.yaml",
        totalSteps: 2,
      });
    });

    expect(useTerminalStore.getState().sessions["workflow-1"]).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// TERMINAL_STARTED
// ---------------------------------------------------------------------------

describe("TERMINAL_STARTED", () => {
  it("marks the workflow terminal inactive after its last running session ends", () => {
    renderHook(() => useInboundMessageRouter());
    const setTerminalSessionActive = vi.spyOn(
      useUiStore.getState(),
      "setTerminalSessionActive"
    );

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        controllerClientId: "controller-1",
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_ENDED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        kind: SESSION_KINDS.AI_CLI,
        status: TERMINAL_SESSION_STATUS.COMPLETED,
      });
    });

    expect(setTerminalSessionActive).toHaveBeenCalledWith("workflow-1", false);
  });

  it("keeps terminal lifecycle messages live while viewing a historical run", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "commit" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-06-08T21-27-08-408Z" as never,
      },
      executionRunRef: "run-2026-07-24T04-29-37-398Z" as never,
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "shell-session-1",
        stepName: "Shell",
        kind: SESSION_KINDS.SHELL,
        controllerClientId: "controller-1",
      });
    });

    expect(useTerminalStore.getState().sessions["workflow-1"]).toMatchObject([
      {
        id: "shell-session-1",
        status: TERMINAL_SESSION_STATUS.RUNNING,
      },
    ]);
  });

  it("filters each MESSAGE_BATCH member as if it had arrived alone", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "commit" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-06-08T21-27-08-408Z" as never,
      },
      executionRunRef: "run-2026-07-24T04-29-37-398Z" as never,
    });
    const executionStateBefore = useWorkflowStore.getState().executionState;

    act(() => {
      dispatch(MESSAGE_TYPES.MESSAGE_BATCH, {
        messages: [
          // Instance-scoped output while browsing history: dropped.
          {
            type: MESSAGE_TYPES.EXECUTION_STATE_CHANGED,
            workflowId: "workflow-1",
            state: EXECUTION_STATES.PAUSING,
          },
          // Execution-owned terminal transport: still applied.
          {
            type: MESSAGE_TYPES.TERMINAL_STARTED,
            workflowId: "workflow-1",
            sessionId: "shell-session-1",
            stepName: "Shell",
            kind: SESSION_KINDS.SHELL,
            controllerClientId: "controller-1",
          },
          { type: "notARealMessageType" },
          { type: MESSAGE_TYPES.SERVER_STARTED, url: "http://127.0.0.1:1" },
        ],
      });
    });

    expect(useWorkflowStore.getState().executionState).toBe(
      executionStateBefore
    );
    expect(useTerminalStore.getState().sessions["workflow-1"]).toMatchObject([
      { id: "shell-session-1" },
    ]);
    expect(webviewWarnMock).toHaveBeenCalledWith(
      "[MessageHandler] Unknown message type: notARealMessageType"
    );
    expect(useSettingsStore.getState().serverUrl).toBe("http://127.0.0.1:1");
  });

  it("expands the output section and shows terminal when auto-focus is enabled", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.getState().setOutputCollapsed(true);
    useUiStore.getState().setActiveOutputTab("workflow-1", OUTPUT_TABS.OUTPUT);
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", true);

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        controllerClientId: "controller-1",
      });
    });

    expect(useUiStore.getState().outputCollapsed).toBe(false);
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe(
      "terminal"
    );
  });

  it("does not switch views on terminal start when auto-focus is disabled", () => {
    renderHook(() => useInboundMessageRouter());

    useUiStore.getState().setActiveWorkflowId("workflow-1");
    useUiStore.getState().setOutputCollapsed(true);
    useUiStore.getState().setActiveOutputTab("workflow-1", OUTPUT_TABS.OUTPUT);
    useSettingsStore
      .getState()
      .updateGlobalSetting("autoFocusOutputOnExecution", false);

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        controllerClientId: "controller-1",
      });
    });

    expect(useUiStore.getState().outputCollapsed).toBe(true);
    expect(useUiStore.getState().activeOutputTabs["workflow-1"]).toBe("output");
  });

  it("updates existing session metadata when terminal reuse reuses the PTY", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        controllerClientId: "controller-1",
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_ENDED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        kind: SESSION_KINDS.AI_CLI,
        exitCode: 1,
        status: TERMINAL_SESSION_STATUS.STOPPED,
        endReason: TERMINAL_END_REASONS.SUPERSEDED,
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 2",
        stepIndex: 1,
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 2,
        controllerClientId: "controller-1",
      });
    });

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].stepName).toBe("Step 2");
    expect(sessions[0].stepIndex).toBe(1);
    expect(sessions[0].promptNumber).toBe(2);
    expect(sessions[0].status).toBe(TERMINAL_SESSION_STATUS.RUNNING);
    // A reused PTY is live again, so the previous end reason must not linger.
    expect(sessions[0].endReason).toBeUndefined();
  });

  it("applies the extension's terminal end status instead of re-deriving it from the exit code", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        controllerClientId: "controller-1",
      });
    });

    act(() => {
      // A killed CLI reports a nonzero code; the stamped status is what counts.
      dispatch(MESSAGE_TYPES.TERMINAL_ENDED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        kind: SESSION_KINDS.AI_CLI,
        exitCode: 1,
        status: TERMINAL_SESSION_STATUS.STOPPED,
        endReason: TERMINAL_END_REASONS.STOPPED,
      });
    });

    const [session] = useTerminalStore.getState().sessions["workflow-1"];
    expect(session.status).toBe(TERMINAL_SESSION_STATUS.STOPPED);
    expect(session.endReason).toBe(TERMINAL_END_REASONS.STOPPED);
  });

  it("keeps existing AI CLI sessions when a different harness starts", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "claude-session",
        stepName: "Claude step",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        harnessId: "claude-cli",
        controllerClientId: "controller-1",
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "copilot-session",
        stepName: "Copilot step",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 2,
        harnessId: "copilot-cli",
        controllerClientId: "controller-1",
      });
    });

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.id)).toEqual([
      "claude-session",
      "copilot-session",
    ]);
  });

  it("keeps the previous AI CLI session for the same harness", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "old-claude-session",
        stepName: "Claude step",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        harnessId: "claude-cli",
        controllerClientId: "controller-1",
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "new-claude-session",
        stepName: "Claude restart",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 2,
        harnessId: "claude-cli",
        controllerClientId: "controller-1",
      });
    });

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.id)).toEqual([
      "old-claude-session",
      "new-claude-session",
    ]);
  });

  // The extension is the sole authority on terminal lifetime: it removes a tab
  // explicitly when a new process takes over that terminal's AI session, rather
  // than the webview guessing from a same-harness TERMINAL_STARTED.
  it("drops only the session the extension removed", () => {
    renderHook(() => useInboundMessageRouter());

    for (const sessionId of ["retained-session", "superseded-session"]) {
      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
          workflowId: "workflow-1",
          sessionId,
          stepName: "Claude step",
          kind: SESSION_KINDS.AI_CLI,
          harnessId: "claude-cli",
          controllerClientId: "controller-1",
        });
      });
    }

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_REMOVED, {
        workflowId: "workflow-1",
        sessionId: "superseded-session",
      });
    });

    expect(
      useTerminalStore
        .getState()
        .sessions["workflow-1"].map((session) => session.id)
    ).toEqual(["retained-session"]);
  });

  // Broadcasts sent while a backgrounded browser tab's socket was down are
  // lost; replay re-announces every open tab and then lists them all.
  describe("terminal tab replay", () => {
    const startTab = (
      workflowId: string,
      sessionId: string,
      extra: Record<string, unknown> = {}
    ) =>
      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
          workflowId,
          sessionId,
          stepName: "Claude step",
          kind: SESSION_KINDS.AI_CLI,
          harnessId: "claude-cli",
          controllerClientId: "controller-1",
          ...extra,
        });
      });

    it("drops tabs missing from a workflow's open-tab list", () => {
      renderHook(() => useInboundMessageRouter());
      startTab("workflow-1", "open-tab");
      startTab("workflow-1", "closed-elsewhere");

      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_OPEN_TABS, {
          workflowId: "workflow-1",
          sessionIds: ["open-tab"],
        });
      });

      expect(
        useTerminalStore.getState().sessions["workflow-1"].map((s) => s.id)
      ).toEqual(["open-tab"]);
    });

    it("reconciles every workflow when the open-tab list is unscoped", () => {
      renderHook(() => useInboundMessageRouter());
      startTab("workflow-1", "workflow-1-tab");
      startTab("workflow-2", "workflow-2-tab");

      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_OPEN_TABS, {
          sessionIds: ["workflow-2-tab"],
        });
      });

      const { sessions } = useTerminalStore.getState();
      expect(sessions["workflow-1"]).toEqual([]);
      expect(sessions["workflow-2"].map((s) => s.id)).toEqual([
        "workflow-2-tab",
      ]);
    });

    it("opens a tab replayed with an end status as ended", () => {
      renderHook(() => useInboundMessageRouter());
      startTab("workflow-1", "ended-tab", {
        status: TERMINAL_SESSION_STATUS.STOPPED,
        endReason: TERMINAL_END_REASONS.STEP_COMPLETE,
      });

      const [session] = useTerminalStore.getState().sessions["workflow-1"];
      expect(session.status).toBe(TERMINAL_SESSION_STATUS.STOPPED);
      expect(session.endReason).toBe(TERMINAL_END_REASONS.STEP_COMPLETE);
    });

    it("ends a running tab whose replay says it already exited", () => {
      renderHook(() => useInboundMessageRouter());
      startTab("workflow-1", "session-1");

      // Its TERMINAL_ENDED was lost while this client was disconnected.
      startTab("workflow-1", "session-1", {
        status: TERMINAL_SESSION_STATUS.STOPPED,
        endReason: TERMINAL_END_REASONS.CLOSED,
      });

      const [session] = useTerminalStore.getState().sessions["workflow-1"];
      expect(session.status).toBe(TERMINAL_SESSION_STATUS.STOPPED);
      expect(session.endReason).toBe(TERMINAL_END_REASONS.CLOSED);
    });

    it("ignores TERMINAL_ENDED for a tab that was already removed", () => {
      renderHook(() => useInboundMessageRouter());
      startTab("workflow-1", "closed-tab");
      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_REMOVED, {
          workflowId: "workflow-1",
          sessionId: "closed-tab",
        });
      });
      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_ENDED, {
          workflowId: "workflow-1",
          sessionId: "closed-tab",
          kind: SESSION_KINDS.AI_CLI,
          exitCode: 1,
          status: TERMINAL_SESSION_STATUS.STOPPED,
          endReason: TERMINAL_END_REASONS.CLOSED,
        });
      });

      expect(useTerminalStore.getState().sessions["workflow-1"]).toEqual([]);
    });
  });

  it("preserves same-harness parallel sessions as separate labeled tabs", () => {
    renderHook(() => useInboundMessageRouter());

    for (const session of [
      {
        sessionId: "parallel-1",
        stepIndex: 1,
        stepName: "Research auth",
      },
      {
        sessionId: "parallel-2",
        stepIndex: 2,
        stepName: "Research database",
      },
      {
        sessionId: "parallel-3",
        stepIndex: 3,
        stepName: "Research performance",
      },
    ]) {
      act(() => {
        dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
          workflowId: "workflow-1",
          sessionId: session.sessionId,
          stepIndex: session.stepIndex,
          stepName: session.stepName,
          kind: SESSION_KINDS.AI_CLI,
          promptNumber: session.stepIndex + 1,
          harnessId: "claude-cli",
          parallelGroupId: "group-1",
          controllerClientId: "controller-1",
        });
      });
    }

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(3);
    expect(
      sessions.map((session) => [session.stepIndex, session.stepName])
    ).toEqual([
      [1, "Research auth"],
      [2, "Research database"],
      [3, "Research performance"],
    ]);
    expect(sessions.every((session) => session.isController)).toBe(false);
  });

  it("keeps multiple script PTY terminal tabs", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "script-session-1",
        stepName: "Script 1",
        kind: SESSION_KINDS.AI_CLI,
        controllerClientId: "controller-1",
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "script-session-2",
        stepName: "Script 2",
        kind: SESSION_KINDS.AI_CLI,
        controllerClientId: "controller-1",
      });
    });

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(2);
    expect(sessions.map((s) => s.id)).toEqual([
      "script-session-1",
      "script-session-2",
    ]);
  });

  it("preserves parallel script PTYs as separate tabs", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "script-session-1",
        stepIndex: 1,
        stepName: "Check auth",
        kind: SESSION_KINDS.AI_CLI,
        parallelGroupId: "group-1",
        controllerClientId: "controller-1",
      });
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "script-session-2",
        stepIndex: 2,
        stepName: "Check database",
        kind: SESSION_KINDS.AI_CLI,
        parallelGroupId: "group-1",
        controllerClientId: "controller-1",
      });
    });

    const sessions = useTerminalStore.getState().sessions["workflow-1"];
    expect(sessions).toHaveLength(2);
    expect(sessions.map((session) => session.parallelGroupId)).toEqual([
      "group-1",
      "group-1",
    ]);
  });

  it("keeps workflow-scoped controller arbitration for every replayed parallel session", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      for (const sessionId of ["parallel-1", "parallel-2"]) {
        dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
          workflowId: "workflow-1",
          sessionId,
          stepIndex: sessionId.endsWith("1") ? 1 : 2,
          stepName: sessionId,
          kind: SESSION_KINDS.AI_CLI,
          harnessId: "claude-cli",
          parallelGroupId: "group-1",
          controllerClientId: "controller-1",
        });
      }
      dispatch(MESSAGE_TYPES.TERMINAL_CONTROLLER_CHANGED, {
        workflowId: "workflow-1",
        sessionId: "parallel-1",
        controllerClientId: "browser:2",
      });
      dispatch(MESSAGE_TYPES.TERMINAL_CONTROLLER_CHANGED, {
        workflowId: "workflow-1",
        sessionId: "parallel-2",
        controllerClientId: "browser:2",
      });
    });

    expect(
      useTerminalStore
        .getState()
        .sessions["workflow-1"].map((session) => session.isController)
    ).toEqual([false, false]);
  });

  it("reclaims control when a stale replay arrives after control was already reassigned", () => {
    const postMessageMock = (window as any).vscodeApi.postMessage as ReturnType<
      typeof vi.fn
    >;
    postMessageMock.mockClear();

    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.CLIENT_ID_ASSIGNED, { clientId: "browser:2" });
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "workflow-1",
      });
      dispatch(MESSAGE_TYPES.TERMINAL_CONTROLLER_CHANGED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        controllerClientId: undefined,
      });
      dispatch(MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED, {
        workflowId: "workflow-1",
      });
      dispatch(MESSAGE_TYPES.TERMINAL_CONTROLLER_CHANGED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        controllerClientId: "browser:2",
      });
    });

    postMessageMock.mockClear();

    act(() => {
      dispatch(MESSAGE_TYPES.TERMINAL_STARTED, {
        workflowId: "workflow-1",
        sessionId: "session-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        promptNumber: 1,
        controllerClientId: "browser:1",
      });
    });

    expect(postMessageMock).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.TERMINAL_CLAIM_CONTROL,
      workflowId: "workflow-1",
      sessionId: "session-1",
    });
  });
});

// ---------------------------------------------------------------------------
// Message listener cleanup
// ---------------------------------------------------------------------------

describe("CLI_WATCH_OUTPUT", () => {
  // The watcher replays *every* CLI entry for a step, condition scripts
  // included, and forwards only the CliOutput — so the phase has to be
  // recovered from its source. Without that every entry arrived prompt-phase,
  // and `appendLiveEntry`'s identity match made the end-condition script
  // overwrite the step's AI response instead of sitting beside it.
  it("recovers the execution phase of a watched condition script's output", () => {
    renderHook(() => useInboundMessageRouter());
    const workflowId = "cli-managed-instance";

    act(() => {
      useUiStore.setState({ activeWorkflowId: workflowId });
      useWorkflowStore.getState().loadWorkflow({
        fileName: "wf.ctrlyoke.json",
        steps: [makePrompt("Step 0")],
      });
    });

    act(() => {
      dispatch(MESSAGE_TYPES.CLI_WATCH_OUTPUT, {
        workflowId,
        stepIndex: 0,
        output: {
          prompt: "do the thing",
          response: "ai response",
          elapsed: 12,
          isStreaming: false,
          runIndex: 0,
          attemptIndex: 0,
          timestampMs: 1000,
        },
      });
      dispatch(MESSAGE_TYPES.CLI_WATCH_OUTPUT, {
        workflowId,
        stepIndex: 0,
        output: {
          response: "1 failing",
          elapsed: 0.4,
          isStreaming: false,
          source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
          exitCode: 1,
          runIndex: 0,
          attemptIndex: 0,
          timestampMs: 2000,
        },
      });
    });

    const entries = useWorkflowStore
      .getState()
      .liveOrderedEntries.filter(
        (entry) => entry.kind === OUTPUT_HISTORY_KINDS.CLI
      );

    expect(entries).toHaveLength(2);
    expect(entries).toMatchObject([
      {
        phase: EXECUTION_PHASES.PROMPT,
        cliOutput: { response: "ai response" },
      },
      {
        phase: EXECUTION_PHASES.END_CONDITION,
        cliOutput: { response: "1 failing", exitCode: 1 },
      },
    ]);
  });
});

describe("cleanup", () => {
  it("stops handling messages after unmount", () => {
    const { unmount } = renderHook(() => useInboundMessageRouter());
    unmount();

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTION_COMPLETED);
    });

    // State should remain IDLE since the listener was removed
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.IDLE
    );
  });
});

describe("message passthroughs", () => {
  it("silently skips replies consumed by window listeners", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      for (const type of WINDOW_LISTENER_REPLY_TYPES) {
        dispatch(type);
      }
    });

    expect(webviewWarnMock).not.toHaveBeenCalledWith(
      expect.stringContaining("Unknown message type")
    );
  });

  it("queues prompt-editor insert requests and opens the editor section", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.getState().setEditorCollapsed(true);
    useEditorStore.getState().setStepType(STEP_TYPES.SCRIPT);

    act(() => {
      dispatch(MESSAGE_TYPES.INSERT_PROMPT_REFERENCES, {
        data: {
          requestId: "insert-1",
          references: ["@src/extension.ts", "@package.json"],
          mode: PROMPT_EDITOR_INSERT_MODES.INSERT,
        },
      });
    });

    expect(useUiStore.getState().editorCollapsed).toBe(false);
    expect(useEditorStore.getState().stepType).toBe(STEP_TYPES.PROMPT);
    expect(useEditorStore.getState().pendingPromptEditorInserts).toEqual([
      {
        requestId: "insert-1",
        references: ["@src/extension.ts", "@package.json"],
        mode: PROMPT_EDITOR_INSERT_MODES.INSERT,
      },
    ]);
  });

  it("does not warn for context reference validation replies handled by the editor", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.CONTEXT_REFS_VALIDATION, {
        seq: 1,
        results: [],
      });
    });

    expect(webviewWarnMock).not.toHaveBeenCalledWith(
      expect.stringContaining("Unknown message type")
    );
  });

  it("does not warn for execute-prompt errors handled by the editor", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.EXECUTE_PROMPT_ERROR, {
        text: "restore me",
      });
    });

    expect(webviewWarnMock).not.toHaveBeenCalledWith(
      expect.stringContaining("Unknown message type")
    );
  });
});

// ---------------------------------------------------------------------------
// PRIOR_CONTEXT_PREVIEW_RESULT
// ---------------------------------------------------------------------------

describe("PRIOR_CONTEXT_PREVIEW_RESULT", () => {
  it("opens the content preview modal with xml language", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.PRIOR_CONTEXT_PREVIEW_RESULT, {
        ref: "previous",
        content: "<priorContext><step>...</step></priorContext>",
      });
    });

    const modal = useUiStore.getState().contentPreviewModal;
    expect(modal).not.toBeNull();
    expect(modal?.language).toBe("xml");
    expect(modal?.ref).toBe("previous");
    expect(modal?.content).toContain("<priorContext>");
  });

  it("includes the ref in the title", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.PRIOR_CONTEXT_PREVIEW_RESULT, {
        ref: "step:1,3",
        content: "",
      });
    });

    expect(useUiStore.getState().contentPreviewModal?.title).toContain(
      "step:1,3"
    );
  });

  it("does not warn about unknown message type", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.PRIOR_CONTEXT_PREVIEW_RESULT, {
        ref: "all",
        content: "",
      });
    });

    expect(webviewWarnMock).not.toHaveBeenCalledWith(
      expect.stringContaining("Unknown message type")
    );
  });
});

// ---------------------------------------------------------------------------
// MCP_CONFIG_PREVIEW_RESULT
// ---------------------------------------------------------------------------

describe("MCP_CONFIG_PREVIEW_RESULT", () => {
  it("opens the content preview modal with json language when found", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT, {
        mcpServerName: "playwright",
        content: '{\n  "id": "playwright"\n}',
        found: true,
      });
    });

    const modal = useUiStore.getState().contentPreviewModal;
    expect(modal).not.toBeNull();
    expect(modal?.language).toBe("json");
    expect(modal?.ref).toBe("playwright");
    expect(modal?.title).toContain("playwright");
    expect(modal?.content).toContain('"id": "playwright"');
  });

  it("uses native panel feedback instead of a modal when not found", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT, {
        mcpServerName: "unknown-server",
        content: "",
        found: false,
      });
    });

    expect(useUiStore.getState().contentPreviewModal).toBeNull();
    expect(useUiStore.getState().toastQueue).toEqual([]);
    expect(window.vscodeApi?.postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
      message: expect.stringContaining("unknown-server"),
      severity: USER_FEEDBACK_SEVERITY.WARNING,
    });
  });

  it("does not warn about unknown message type", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT, {
        mcpServerName: "playwright",
        content: "{}",
        found: true,
      });
    });

    expect(webviewWarnMock).not.toHaveBeenCalledWith(
      expect.stringContaining("Unknown message type")
    );
  });
});

// ---------------------------------------------------------------------------
// Recently deleted (history trash)
// ---------------------------------------------------------------------------

describe("Recently deleted messages", () => {
  beforeEach(() => {
    useUiStore.getState().clearToasts();
    useHistoryTrashStore.setState({
      listing: undefined,
      clearPreview: undefined,
      pendingEntryIds: [],
    });
  });

  it("HISTORY_TRASHED shows a toast whose Undo restores that entry", () => {
    const postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.HISTORY_TRASHED]({
        type: MESSAGE_TYPES.HISTORY_TRASHED,
        entryId: "entry-1",
        kind: HISTORY_TRASH_ENTRY_KINDS.ALL,
        message: "Moved 3 workflows (5 runs) to Recently deleted",
        skippedLive: ["live-key"],
        trashedLineages: [
          { workflowKey: "wf-trashed", workflowName: "Trashed" },
        ],
      });
    });

    const [toast] = useUiStore.getState().toastQueue;
    expect(toast).toMatchObject({
      message: "Moved 3 workflows (5 runs) to Recently deleted",
      detail: "1 running workflow was kept.",
    });
    toast.action?.onClick();
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.HISTORY_TRASH_RESTORE,
      entryId: "entry-1",
    });
    postMessage.mockRestore();
  });

  it("locks only the displayed lineage after it is confirmed trashed", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-viewed" as never,
        kind: "draft",
      },
      recentWorkflows: [],
    });
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.HISTORY_TRASHED]({
        type: MESSAGE_TYPES.HISTORY_TRASHED,
        entryId: "entry-1",
        kind: HISTORY_TRASH_ENTRY_KINDS.LINEAGE,
        message: "Moved workflow to Recently deleted",
        skippedLive: [],
        trashedLineages: [
          { workflowKey: "wf-viewed", workflowName: "Viewed workflow" },
        ],
      });
    });
    expect(useUiStore.getState().viewingDeletedWorkflow).toEqual({
      workflowKey: "wf-viewed",
      workflowName: "Viewed workflow",
    });
  });

  it("does not lock the displayed lineage when only some of its runs were trashed", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-viewed" as never,
        kind: "draft",
      },
      viewingDeletedWorkflow: null,
    });
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.HISTORY_TRASHED]({
        type: MESSAGE_TYPES.HISTORY_TRASHED,
        entryId: "entry-1",
        kind: HISTORY_TRASH_ENTRY_KINDS.RUN,
        message: "Moved run #3 to Recently deleted",
        skippedLive: [],
        trashedLineages: [],
      });
    });
    expect(useUiStore.getState().viewingDeletedWorkflow).toBeNull();
  });

  it("unlocks the displayed lineage after a successful restore", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-viewed" as never,
        kind: "draft",
      },
      viewingDeletedWorkflow: {
        workflowKey: "wf-viewed" as never,
        workflowName: "Viewed workflow",
      },
    });
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.HISTORY_TRASH_RESULT]({
        type: MESSAGE_TYPES.HISTORY_TRASH_RESULT,
        action: "restore",
        entryId: "entry-1",
        ok: true,
        message: "Restored workflow",
        workflowKeys: ["wf-viewed"],
      });
    });
    expect(useUiStore.getState().viewingDeletedWorkflow).toBeNull();
  });

  it("does not lock the displayed lineage when trash confirmation omits its key", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-viewed" as never,
        kind: "draft",
      },
      viewingDeletedWorkflow: null,
    });
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.HISTORY_TRASHED]({
        type: MESSAGE_TYPES.HISTORY_TRASHED,
        entryId: "entry-1",
        kind: HISTORY_TRASH_ENTRY_KINDS.ALL,
        message: "Other workflows moved to Recently deleted",
        skippedLive: ["wf-viewed"],
        trashedLineages: [{ workflowKey: "wf-other", workflowName: "Other" }],
      });
    });
    expect(useUiStore.getState().viewingDeletedWorkflow).toBeNull();
  });

  it("HISTORY_TRASH_RESULT clears the entry's pending state and reports the outcome", () => {
    useHistoryTrashStore.getState().markEntryPending("entry-1");
    act(() => {
      createMessageHandlers(false)[MESSAGE_TYPES.HISTORY_TRASH_RESULT]({
        type: MESSAGE_TYPES.HISTORY_TRASH_RESULT,
        action: "restore",
        entryId: "entry-1",
        ok: false,
        message: "That item is no longer in Recently deleted.",
      });
    });

    expect(useHistoryTrashStore.getState().pendingEntryIds).toEqual([]);
    expect(useUiStore.getState().toastQueue[0]).toMatchObject({
      severity: USER_FEEDBACK_SEVERITY.ERROR,
    });
  });

  it("HISTORY_TRASH_LIST and HISTORY_CLEAR_PREVIEW land in the trash store", () => {
    useHistoryTrashStore.getState().requestClearPreview("preview-1");
    act(() => {
      const handlers = createMessageHandlers(false);
      handlers[MESSAGE_TYPES.HISTORY_TRASH_LIST]({
        entries: [],
        retentionDays: 30,
        totalBytes: 0,
      });
      handlers[MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW]({
        requestId: "preview-1",
        preview: { lineageCount: 1, runCount: 2, bytes: 3, liveLineages: [] },
      });
    });

    expect(useHistoryTrashStore.getState().listing).toEqual({
      entries: [],
      retentionDays: 30,
      totalBytes: 0,
    });
    expect(useHistoryTrashStore.getState().clearPreview?.preview).toEqual({
      lineageCount: 1,
      runCount: 2,
      bytes: 3,
      liveLineages: [],
    });
  });
});

describe("captureAndSendThemeVars theme kind", () => {
  const originalBodyClass = document.body.className;

  afterEach(() => {
    document.body.className = originalBodyClass;
  });

  function capturedThemeKind(bodyClasses: string[]): unknown {
    document.body.className = bodyClasses.join(" ");
    const vscodeApi = getVsCodeApi();
    const postMessage = vi.spyOn(vscodeApi, "postMessage");
    try {
      captureAndSendThemeVars(vscodeApi);
      expect(postMessage).toHaveBeenCalledTimes(1);
      const message = postMessage.mock.calls[0][0] as {
        type: string;
        vars: Record<string, string>;
      };
      expect(message.type).toBe(MESSAGE_TYPES.THEME_VARS_CAPTURED);
      return message.vars[THEME_KIND_CSS_VAR];
    } finally {
      postMessage.mockRestore();
    }
  }

  it("maps a high-contrast light body (both HC classes) to high-contrast-light", () => {
    expect(
      capturedThemeKind([
        VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST,
        VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST_LIGHT,
      ])
    ).toBe(THEME_KINDS.HIGH_CONTRAST_LIGHT);
  });

  it("maps the remaining VS Code body classes to their theme kinds", () => {
    expect(capturedThemeKind([VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST])).toBe(
      THEME_KINDS.HIGH_CONTRAST
    );
    expect(capturedThemeKind([VSCODE_THEME_BODY_CLASSES.DARK])).toBe(
      THEME_KINDS.DARK
    );
    expect(capturedThemeKind([VSCODE_THEME_BODY_CLASSES.LIGHT])).toBe(
      THEME_KINDS.LIGHT
    );
    expect(capturedThemeKind([])).toBe(THEME_KINDS.LIGHT);
  });
});

// Regression: the attempt's prompt reaches the output pane only through the
// live entry. Every CLI output update after the first one (streamed batches,
// the completed aggregate) arrives without it, so an update must never erase
// a prompt the entry already holds.
describe("attempt prompt on live CLI entries", () => {
  const livePrompts = () =>
    useWorkflowStore
      .getState()
      .liveOrderedEntries.map((entry) =>
        entry.kind === OUTPUT_HISTORY_KINDS.CLI ? entry.prompt : undefined
      );

  it("keeps a queue step's prompt when its completed output replaces the placeholder", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Fix the bug")],
      });
      dispatch(MESSAGE_TYPES.CLI_OUTPUT, {
        stepIndex: 0,
        prompt: "Fix the bug",
        output: {
          elapsed: 0,
          isStreaming: true,
          timestampMs: 1000,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
      dispatch(MESSAGE_TYPES.CLI_OUTPUT, {
        stepIndex: 0,
        output: {
          elapsed: 5,
          isStreaming: false,
          timestampMs: 1000,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
    });

    expect(livePrompts()).toEqual(["Fix the bug"]);
  });

  it("keeps a finalStep pass's prompt when its completed output replaces the placeholder", () => {
    renderHook(() => useInboundMessageRouter());

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Step 0")],
        finalStep: makePrompt("Review everything"),
      });
      dispatch(MESSAGE_TYPES.FINAL_PROMPT_OUTPUT, {
        loopIndex: 0,
        prompt: "Review everything",
        output: {
          elapsed: 0,
          isStreaming: true,
          timestampMs: 1000,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
      dispatch(MESSAGE_TYPES.FINAL_PROMPT_OUTPUT, {
        loopIndex: 0,
        output: {
          elapsed: 5,
          isStreaming: false,
          timestampMs: 1000,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
    });

    expect(livePrompts()).toEqual(["Review everything"]);
  });

  it("keeps the prompt of a CLI-managed run's attempt across watch updates", () => {
    renderHook(() => useInboundMessageRouter());
    const workflowId = "wf-watched";

    act(() => {
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "wf.yaml",
        steps: [makePrompt("Fix the bug")],
      });
      useUiStore.setState({ activeWorkflowId: workflowId });
      dispatch(MESSAGE_TYPES.CLI_WATCH_OUTPUT, {
        workflowId,
        stepIndex: 0,
        prompt: "Fix the bug",
        output: {
          elapsed: 0,
          isStreaming: true,
          timestampMs: 1000,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
      dispatch(MESSAGE_TYPES.CLI_WATCH_OUTPUT, {
        workflowId,
        stepIndex: 0,
        output: {
          elapsed: 5,
          isStreaming: false,
          timestampMs: 1000,
          runIndex: 0,
          attemptIndex: 0,
        },
      });
    });

    expect(livePrompts()).toEqual(["Fix the bug"]);
  });
});

describe("SERVER_RESTARTING in the browser dashboard", () => {
  const restart = {
    type: MESSAGE_TYPES.SERVER_RESTARTING,
    https: false,
    loopbackOnly: false,
    tokenChanged: false,
  };
  const expectRestart = vi.fn();

  beforeEach(() => {
    expectRestart.mockClear();
    window.__cyExpectServerRestart = expectRestart;
    window.history.replaceState(null, "", "/?token=abc");
    useSettingsStore.setState({ clientIsLocal: false, serverRestart: null });
  });

  afterEach(() => {
    delete window.__cyExpectServerRestart;
  });

  const currentPort = () =>
    Number(
      window.location.port || (window.location.protocol === "https:" ? 443 : 80)
    );

  it("keeps the connection banner away while the server comes back at the same address", () => {
    createMessageHandlers(true)[MESSAGE_TYPES.SERVER_RESTARTING]({
      ...restart,
      port: currentPort(),
    });
    expect(useSettingsStore.getState().serverRestart).not.toBeNull();
    expect(expectRestart).toHaveBeenCalledWith(120_000);
  });

  it("keeps it away for good when the server moves, so it can't cover the notice", () => {
    createMessageHandlers(true)[MESSAGE_TYPES.SERVER_RESTARTING]({
      ...restart,
      port: currentPort() + 1,
    });
    expect(expectRestart).toHaveBeenCalledWith(24 * 60 * 60 * 1000);
  });

  it.each([
    ["refused, so it clears the notice", undefined, true],
    ["that stopped the server keeps the notice", true, false],
  ])("a restart %s", (_name, serverStopped, cleared) => {
    const handlers = createMessageHandlers(true);
    handlers[MESSAGE_TYPES.SERVER_RESTARTING]({
      ...restart,
      port: currentPort(),
      updatingToVersion: "2.0.0",
    });
    handlers[MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED]({
      type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
      state: {
        status: SERVER_UPDATE_STATUSES.FAILED,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        stage: SERVER_UPDATE_STAGES.RESTART,
        message: "no",
        serverStopped,
      },
    });
    expect(useSettingsStore.getState().serverRestart === null).toBe(cleared);
  });

  it("leaves the VS Code panel's connection alone", () => {
    createMessageHandlers(false)[MESSAGE_TYPES.SERVER_RESTARTING]({
      ...restart,
      port: currentPort() + 1,
    });
    expect(expectRestart).not.toHaveBeenCalled();
  });
});

describe("HOSTED_CLIENT_INFO version reload", () => {
  const hostedInfo = (serverVersion?: string) => ({
    type: MESSAGE_TYPES.HOSTED_CLIENT_INFO,
    clientIsLocal: true,
    serverVersion,
  });

  beforeEach(() => {
    sessionStorage.clear();
    useSettingsStore.setState({ serverUpdateVersion: null });
    window.__ctrlyokeServerVersion = "1.0.0";
    window.__cyReload = vi.fn();
  });

  afterEach(() => {
    window.__cyReload = undefined;
  });

  it("does nothing for the same or unknown server version", () => {
    const handler =
      createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO];
    handler(hostedInfo("1.0.0"));
    handler(hostedInfo(undefined));
    expect(window.__cyReload).not.toHaveBeenCalled();
  });

  it("does not reload when the page version is unknown", () => {
    window.__ctrlyokeServerVersion = undefined;
    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(window.__cyReload).not.toHaveBeenCalled();
  });

  it("reloads once when the server version differs", () => {
    const handler =
      createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO];
    handler(hostedInfo("2.0.0"));
    handler(hostedInfo("2.0.0"));
    expect(window.__cyReload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("ctrlyoke-reloaded-server-version")).toBe(
      "2.0.0"
    );
  });

  it("does not reload in the VS Code panel", () => {
    createMessageHandlers(false)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(window.__cyReload).not.toHaveBeenCalled();
  });

  it("does not reload when sessionStorage is unavailable", () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window,
      "sessionStorage"
    );
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get: () => {
        throw new Error("storage blocked");
      },
    });
    try {
      createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
        hostedInfo("2.0.0")
      );
      expect(window.__cyReload).not.toHaveBeenCalled();
    } finally {
      if (descriptor)
        Object.defineProperty(window, "sessionStorage", descriptor);
    }
  });

  it("flushes a pending new-step draft before reloading", () => {
    const writes: unknown[] = [];
    window.vscodeApi = {
      postMessage: vi.fn(),
      getState: () => ({}),
      setState: (state) => writes.push(state),
    };
    useEditorStore.getState().setPromptText("unsent draft");
    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      editorState: { promptText: "unsent draft" },
    });
    expect(window.__cyReload).toHaveBeenCalledOnce();
    delete window.vscodeApi;
  });

  it("flushes a new-step draft set aside while editing", () => {
    const writes: unknown[] = [];
    window.vscodeApi = {
      postMessage: vi.fn(),
      getState: () => ({}),
      setState: (state) => writes.push(state),
    };
    useEditorStore.getState().setPromptText("saved aside");
    const savedNewPromptState = captureCurrentNewStepDraft();
    useEditorStore.setState({
      selectionTarget: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      savedNewPromptState,
      isDirty: false,
    });

    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );

    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      editorState: { promptText: "saved aside" },
    });
    expect(window.__cyReload).toHaveBeenCalledOnce();
    delete window.vscodeApi;
  });

  it("shows the update notice when an existing step has unsaved edits", () => {
    useEditorStore.setState({
      selectionTarget: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      isDirty: true,
    });
    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(window.__cyReload).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().serverUpdateVersion).toBe("2.0.0");
  });

  it.each([
    ["an empty field, as on an untouched page", `<input autofocus />`],
    ["a checkbox", `<input type="checkbox" checked />`],
    [
      "a terminal, which the restart closed",
      `<div class="xterm"><textarea autofocus>ls</textarea></div>`,
    ],
  ])("reloads with the keyboard in %s", (_name, html) => {
    document.body.innerHTML = html;
    document.querySelector<HTMLElement>("input, textarea")!.focus();
    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(window.__cyReload).toHaveBeenCalledOnce();
    document.body.innerHTML = "";
  });

  it.each([
    ["a field with text", `<input value="half-typed name" />`],
    ["an editor", `<div contenteditable="true" tabindex="0"></div>`],
  ])("shows the update notice with the keyboard in %s", (_name, html) => {
    document.body.innerHTML = html;
    (document.body.firstElementChild as HTMLElement).focus();
    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(window.__cyReload).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().serverUpdateVersion).toBe("2.0.0");
    document.body.innerHTML = "";
  });

  it("shows the update notice while an attachment is still pending", () => {
    useEditorStore.setState({
      promptText: `${PASTING_IMAGE_PLACEHOLDER.slice(0, -1)} 1234567890]`,
      isDirty: true,
    });
    createMessageHandlers(true)[MESSAGE_TYPES.HOSTED_CLIENT_INFO](
      hostedInfo("2.0.0")
    );
    expect(window.__cyReload).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().serverUpdateVersion).toBe("2.0.0");
  });
});
