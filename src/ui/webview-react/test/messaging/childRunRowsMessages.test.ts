/**
 * Child attempt rows in the store: `RUN_VIEW_LOADED` replaces them (so a switch
 * clears them) and `CHILD_RUN_ROWS_UPDATED` refreshes them only while the run it
 * names is the one on screen.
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
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";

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

function row(name: string): ChildRunRowData {
  return {
    attemptsTruncated: false,
    child: { segment: "step-1", attempt: 1 },
    stepId: "step-1",
    name,
    executionState: EXECUTION_STATES.RUNNING,
    stepsRun: 0,
    stepCount: 1,
    descendantCount: 0,
  };
}

function dispatch(type: string, payload: Record<string, unknown> = {}) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type, ...payload } })
    );
  });
}

function runViewLoaded(extra: Record<string, unknown> = {}) {
  dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
    address: BASE,
    workingFile: { steps: [{ prompt: "base" }], definitionRevision: 9 },
    runSummaries: [],
    workflowProperties: {},
    descriptorRevision: 2,
    ...extra,
  });
}

const names = () => useUiStore.getState().childRunRows.map((r) => r.name);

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

describe("child run rows in the store", () => {
  it("takes the rows a run view arrives with, and clears them with the next view", () => {
    runViewLoaded({ childRunRows: [row("first")] });
    expect(names()).toEqual(["first"]);

    runViewLoaded({});
    expect(names()).toEqual([]);
  });

  it("applies an update for the run that is shown", () => {
    runViewLoaded({ childRunRows: [row("first")] });

    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: { workflowKey: "parent", runRef: "run-1" },
      rows: [row("refreshed")],
    });

    expect(names()).toEqual(["refreshed"]);
  });

  it("matches the applied run while navigation to another run is in flight", () => {
    runViewLoaded({ childRunRows: [row("first")] });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "parent",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-next",
      } as unknown as WorkflowLineageViewAddress,
    });

    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: { workflowKey: "parent", runRef: "run-1" },
      rows: [row("refreshed")],
    });

    expect(names()).toEqual(["refreshed"]);
  });

  it("ignores an update for a run that is not shown", () => {
    runViewLoaded({ childRunRows: [row("first")] });

    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: { workflowKey: "parent", runRef: "run-2" },
      rows: [row("other run")],
    });
    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: {
        workflowKey: "parent",
        runRef: "run-1",
        child: [{ segment: "step-1", attempt: 1 }],
      },
      rows: [row("a child's own rows")],
    });

    expect(names()).toEqual(["first"]);
  });

  it("accepts an update for the child run a run-mode frame shows", () => {
    useUiStore.setState({
      displayedViewAddress: LEVEL_1,
      appliedViewAddress: LEVEL_1,
      inlineFrames: [
        {
          depth: 1,
          address: LEVEL_1,
          committed: true,
          label: "Verify",
          summary: "Inline workflow",
          mode: INLINE_FRAME_MODES.RUN,
          selection: { attempt: 1 },
          attempts: [1],
        },
      ],
    });

    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: { workflowKey: "parent", runRef: "run-1" },
      rows: [row("parent's rows")],
    });
    expect(names()).toEqual([]);

    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: {
        workflowKey: "parent",
        runRef: "run-1",
        child: [{ segment: "step-1", attempt: 1 }],
      },
      rows: [row("nested")],
    });
    expect(names()).toEqual(["nested"]);
  });
});
