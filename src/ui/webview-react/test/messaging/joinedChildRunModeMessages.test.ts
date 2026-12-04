/**
 * A joined child's editable run-mode frame through the real inbound router
 * (phase 4 design §6.6, §8.3): its undo history survives its own commit, which
 * republishes the frame's snapshot, while a read-only frame (a file child)
 * keeps the phase 3 behaviour of starting each snapshot fresh.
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
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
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

function openFrame(readOnly: boolean, revision: number): void {
  const view: Omit<InlineProjectionViewMessage, "type"> = {
    frames: [runFrame()],
    base: BASE,
    address: LEVEL_1,
    definition: { steps: [{ prompt: "projected" }] },
    definitionRevision: revision,
    descriptorRevision: 2,
    ...(readOnly
      ? {
          readOnly: {
            reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
            message:
              INLINE_PROJECTION_READ_ONLY_MESSAGES[
                INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
              ],
          },
        }
      : {}),
  };
  act(() => dispatch(MESSAGE_TYPES.INLINE_PROJECTION_VIEW, view as never));
}

function childRunViewLoaded(steps: Array<Record<string, unknown>>): void {
  act(() =>
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
      address: LEVEL_1,
      workingFile: {
        steps,
        definitionRevision: 1,
        _runtime: { executionState: EXECUTION_STATES.COMPLETED },
      },
      history: null,
      runSummaries: [],
      workflowProperties: {},
      descriptorRevision: 2,
      workflowName: "Release",
    })
  );
}

const pastCount = () => useWorkflowStore.temporal.getState().pastStates.length;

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

describe("undo history in a joined child's run-mode frame", () => {
  it("survives the frame's own commit, which republishes its snapshot", () => {
    openFrame(false, 4);
    childRunViewLoaded([{ prompt: "ran" }]);
    expect(pastCount()).toBe(0);

    // A step edit the zundo store recorded.
    act(() => {
      useWorkflowStore.setState({
        steps: [{ prompt: "ran" }, { prompt: "follow-up" }],
      });
    });
    expect(pastCount()).toBeGreaterThan(0);
    const recorded = pastCount();

    // The commit republishes the frame (revision ahead) and its snapshot.
    openFrame(false, 5);
    childRunViewLoaded([{ prompt: "ran" }, { prompt: "follow-up" }]);

    expect(pastCount()).toBe(recorded);
  });

  it("starts fresh for a frame the host keeps read-only", () => {
    openFrame(true, 4);
    childRunViewLoaded([{ prompt: "ran" }]);
    act(() => {
      useWorkflowStore.setState({
        steps: [{ prompt: "ran" }, { prompt: "x" }],
      });
    });
    expect(pastCount()).toBeGreaterThan(0);

    childRunViewLoaded([{ prompt: "ran" }, { prompt: "x" }]);
    expect(pastCount()).toBe(0);
  });

  it("is dropped on entering another frame", () => {
    openFrame(false, 4);
    childRunViewLoaded([{ prompt: "ran" }]);
    act(() => {
      useWorkflowStore.setState({
        steps: [{ prompt: "ran" }, { prompt: "x" }],
      });
    });
    expect(pastCount()).toBeGreaterThan(0);

    const other: InlineAddress = { ...LEVEL_1, levels: [{ attempt: 2 }] };
    act(() =>
      dispatch(MESSAGE_TYPES.INLINE_PROJECTION_VIEW, {
        frames: [{ ...runFrame(), address: other }],
        base: BASE,
        address: other,
        definition: { steps: [] },
        definitionRevision: 4,
      })
    );
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: other,
        workingFile: {
          steps: [{ prompt: "attempt two" }],
          definitionRevision: 1,
        },
        history: null,
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 2,
      })
    );
    expect(pastCount()).toBe(0);
  });
});
