/**
 * Run-mode inline frames through the real inbound router (phase 3 design note
 * §2.1–§2.2): the host publishes the frame stack, then the child run's own
 * view under the INLINE address. The client keeps its frames, shows the
 * child's steps and history, and leaves the base's revisions alone.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { resetInlineProjectionHandlersForTests } from "@messaging/inlineProjectionMessageHandlers";
import { useWorkflowStore } from "@store/workflowStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineProjectionViewFrame,
  InlineProjectionViewMessage,
} from "@root/types/WebviewMessageTypes";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const BASE = {
  workflowKey: "parent",
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-1",
} as unknown as WorkflowLineageViewAddress;

const LEVEL_1: InlineAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: BASE,
  inlinePath: ["step-1"],
  levels: [{ attempt: 1 }],
};

function runFrame(): InlineProjectionViewFrame {
  return {
    depth: 1,
    address: LEVEL_1,
    committed: true,
    label: "Verify",
    summary: "Inline workflow",
    mode: INLINE_FRAME_MODES.RUN,
    selection: { attempt: 1 },
    attempts: [1],
  };
}

function dispatch(type: string, payload: Record<string, unknown> = {}) {
  window.dispatchEvent(
    new MessageEvent("message", { data: { type, ...payload } })
  );
}

function publishView(view: Omit<InlineProjectionViewMessage, "type">): void {
  act(() => dispatch(MESSAGE_TYPES.INLINE_PROJECTION_VIEW, view as never));
}

function openRunMode(): void {
  publishView({
    frames: [runFrame()],
    base: BASE,
    baseLabel: "Release — Run 7",
    address: LEVEL_1,
    definition: { steps: [{ prompt: "projected" }] },
    definitionRevision: 4,
    descriptorRevision: 2,
  });
}

/** The child run's own view, as `loadShownRunViewForClient` sends it. */
function childRunViewLoaded(
  steps: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {}
): void {
  act(() =>
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
      address: LEVEL_1,
      workingFile: {
        steps,
        // The child's own revision, unrelated to the base's.
        definitionRevision: 1,
        _runtime: { executionState: EXECUTION_STATES.COMPLETED },
      },
      history: null,
      runSummaries: [],
      workflowProperties: {},
      descriptorRevision: 2,
      workflowName: "Release",
      ...extra,
    })
  );
}

const prompts = () =>
  useWorkflowStore.getState().steps.map((step: any) => step.prompt);

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    displayedViewAddress: BASE,
    appliedViewAddress: BASE,
    appliedDefinitionRevision: 3,
    displayedDefinitionRevision: 3,
    pendingRunViewRequestId: null,
  });
  useEditorStore.getState().resetEditor();
  resetInlineProjectionHandlersForTests();
  renderHook(() => useInboundMessageRouter());
});

describe("a run-mode inline frame", () => {
  it("keeps its frames when the child run's view arrives and shows the child's steps", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran one" }, { prompt: "ran two" }]);

    const ui = useUiStore.getState();
    expect(ui.inlineFrames).toHaveLength(1);
    expect(ui.inlineBaseLabel).toBe("Release — Run 7");
    expect(ui.displayedViewAddress).toEqual(LEVEL_1);
    expect(ui.appliedViewAddress).toEqual(LEVEL_1);
    expect(ui.isViewingHistory).toBe(true);
    expect(prompts()).toEqual(["ran one", "ran two"]);
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
  });

  it("leaves the base's revisions to the next mutation, not the child's own", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    const ui = useUiStore.getState();
    expect(ui.displayedDefinitionRevision).toBe(4);
    expect(ui.appliedDefinitionRevision).toBe(4);
  });

  it("does not drop a child snapshot whose revision is below the base's", () => {
    openRunMode();
    // Revision 1 against an applied 4 would read as regressive for a RUN view.
    childRunViewLoaded([{ prompt: "ran" }]);
    expect(prompts()).toEqual(["ran"]);
  });

  it("keeps the child's steps when the host re-publishes the same frame", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    publishView({
      frames: [runFrame()],
      base: BASE,
      baseLabel: "Release — Run 7",
      address: LEVEL_1,
      definition: { steps: [{ prompt: "projected" }] },
      definitionRevision: 5,
    });

    expect(prompts()).toEqual(["ran"]);
    expect(useUiStore.getState().displayedDefinitionRevision).toBe(5);
  });

  it("delivers the bound child's pushes, which a definition frame would ignore", () => {
    openRunMode();
    childRunViewLoaded([{ prompt: "ran" }]);

    act(() =>
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.RUNNING,
      })
    );
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.RUNNING
    );
  });

  it("ignores the parent's pushes while a definition-mode frame is open", () => {
    publishView({
      frames: [{ ...runFrame(), mode: INLINE_FRAME_MODES.DEFINITION }],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "projected" }] },
      definitionRevision: 4,
    });
    act(() =>
      dispatch(MESSAGE_TYPES.EXECUTION_STATE_CHANGED, {
        state: EXECUTION_STATES.RUNNING,
      })
    );
    expect(useWorkflowStore.getState().executionState).not.toBe(
      EXECUTION_STATES.RUNNING
    );
    expect(useUiStore.getState().isViewingHistory).toBe(false);
  });

  it("a RUN address snapshot still leaves the projection", () => {
    openRunMode();
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: BASE,
        workingFile: { steps: [{ prompt: "base" }], definitionRevision: 9 },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    expect(useUiStore.getState().inlineFrames).toEqual([]);
    expect(prompts()).toEqual(["base"]);
  });
});
