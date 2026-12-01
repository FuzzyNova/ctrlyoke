import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { getVsCodeApi, setOutboundMessageGuard } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import {
  installInlineProjectionExitGuard,
  resetInlineProjectionExitForTests,
  runAfterLeavingInlineProjection,
} from "@utils/inlineProjectionExit";
import { startNewBlankWorkflow } from "@utils/newWorkflow";

const base: WorkflowViewAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};

const inlineAddress = {
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base,
  inlinePath: [],
} as unknown as WorkflowViewAddress;

const postMessage = vi.fn();

function openProjection(): void {
  useUiStore.setState({
    inlineFrames: [
      {
        depth: 1,
        address: null,
        committed: true,
        label: "Step 3",
        summary: "Inline workflow",
      },
    ],
    displayedViewAddress: inlineAddress,
    appliedViewAddress: inlineAddress,
    pendingRunViewRequestId: null,
  } as never);
}

/** What the client goes through when the host closes the frames and the root loads. */
function leaveToLoadedRoot(): void {
  useUiStore.getState().clearInlineProjection();
  useUiStore.setState({
    displayedViewAddress: base,
    pendingRunViewRequestId: "run-view-1",
  });
  useUiStore.setState({
    appliedViewAddress: base,
    pendingRunViewRequestId: null,
  });
}

function sentTypes(): unknown[] {
  return postMessage.mock.calls.map(([message]) => message.type);
}

describe("inlineProjectionExit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useUiStore.getState().resetUi();
    useUiStore.getState().clearInlineProjection();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
  });

  afterEach(() => {
    resetInlineProjectionExitForTests();
    setOutboundMessageGuard(null);
    vi.useRealTimers();
  });

  it("runs the action at once outside a projection", () => {
    const action = vi.fn();
    runAfterLeavingInlineProjection(action);
    expect(action).toHaveBeenCalledTimes(1);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("closes every frame and runs the action only once the root has loaded", () => {
    openProjection();
    const action = vi.fn();
    runAfterLeavingInlineProjection(action);

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
    // Frames gone but the root not loaded yet: still waiting.
    useUiStore.getState().clearInlineProjection();
    useUiStore.setState({
      displayedViewAddress: base,
      pendingRunViewRequestId: "run-view-1",
    });
    vi.advanceTimersByTime(1);
    expect(action).not.toHaveBeenCalled();

    useUiStore.setState({
      appliedViewAddress: base,
      pendingRunViewRequestId: null,
    });
    expect(action).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("drops the action when the root never loads", () => {
    openProjection();
    const action = vi.fn();
    runAfterLeavingInlineProjection(action);
    vi.advanceTimersByTime(20000);
    leaveToLoadedRoot();
    vi.runAllTimers();
    expect(action).not.toHaveBeenCalled();
  });

  describe("outbound guard", () => {
    beforeEach(() => installInlineProjectionExitGuard());

    it("holds back a message the host accepts only from the root, then sends it", () => {
      openProjection();
      getVsCodeApi().postMessage({
        type: MESSAGE_TYPES.LOAD_WORKFLOW,
        filePath: "other.ctrlyoke.yaml",
      });
      expect(sentTypes()).toEqual([MESSAGE_TYPES.CLOSE_INLINE_PROJECTION]);

      leaveToLoadedRoot();
      vi.runAllTimers();
      expect(sentTypes()).toEqual([
        MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
        MESSAGE_TYPES.LOAD_WORKFLOW,
      ]);
    });

    it("sends served messages straight through inside a projection", () => {
      openProjection();
      getVsCodeApi().postMessage({ type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS });
      expect(sentTypes()).toEqual([MESSAGE_TYPES.GET_RECENT_WORKFLOWS]);
    });

    it("sends everything straight through outside a projection", () => {
      getVsCodeApi().postMessage({ type: MESSAGE_TYPES.CLEAR_WORKFLOW });
      expect(sentTypes()).toEqual([MESSAGE_TYPES.CLEAR_WORKFLOW]);
    });
  });

  it("starts naming a new workflow only after leaving, so the root's reload is not named", () => {
    openProjection();
    const before = useUiStore.getState().newWorkflowNamingRequest;
    startNewBlankWorkflow(getVsCodeApi());

    expect(useUiStore.getState().newWorkflowNamingRequest).toBe(before);
    expect(sentTypes()).toEqual([MESSAGE_TYPES.CLOSE_INLINE_PROJECTION]);

    leaveToLoadedRoot();
    vi.runAllTimers();
    expect(useUiStore.getState().newWorkflowNamingRequest).toBe(before + 1);
    expect(sentTypes()).toEqual([
      MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      MESSAGE_TYPES.CLEAR_WORKFLOW,
    ]);
  });
});
