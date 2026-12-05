import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditInNewRun } from "@hooks/useEditInNewRun";
import { useUiStore } from "@store/uiStore";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineFrameMode,
} from "@root/types/DashboardConstants";

const postMessage = vi.fn();

const RUN_BASE = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-1" as never,
};
const DRAFT_BASE = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const READ_ONLY = {
  reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
  message: "started",
};

function inlineAddress(base: unknown) {
  return {
    workflowKey: "wf",
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath: ["step-1"],
  } as never;
}

function openFrame(options: {
  base?: unknown;
  mode?: InlineFrameMode;
  committed?: boolean;
  readOnly?: boolean;
}): void {
  useUiStore.setState({
    inlineFrames: [
      {
        depth: 1,
        address: inlineAddress(options.base ?? RUN_BASE),
        committed: options.committed ?? true,
        label: "Step 1",
        summary: "Inline workflow",
        mode: options.mode ?? INLINE_FRAME_MODES.DEFINITION,
      },
    ],
    inlineProjectionReadOnly: options.readOnly ? READ_ONLY : null,
  });
}

describe("useEditInNewRun", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
  });

  it("is null with no inline frame", () => {
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toBeNull();
  });

  it("is null for a definition frame that is not read-only (still editable)", () => {
    openFrame({});
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toBeNull();
  });

  it("is offered on a read-only definition frame of a run, not flagged run mode", () => {
    openFrame({ readOnly: true });
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toMatchObject({ runMode: false });
  });

  it("is offered on a run-mode frame, flagged run mode", () => {
    openFrame({ mode: INLINE_FRAME_MODES.RUN });
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toMatchObject({ runMode: true });
  });

  it("is null on a draft base, which is already editable", () => {
    openFrame({ base: DRAFT_BASE, readOnly: true });
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toBeNull();
  });

  it("is null for an uncommitted frame", () => {
    openFrame({ committed: false, mode: INLINE_FRAME_MODES.RUN });
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toBeNull();
  });

  it("follows the store: appears when the wrapper starts, goes when the frames close", () => {
    openFrame({});
    const { result } = renderHook(() => useEditInNewRun());
    expect(result.current).toBeNull();
    act(() => useUiStore.setState({ inlineProjectionReadOnly: READ_ONLY }));
    expect(result.current).not.toBeNull();
    act(() => useUiStore.setState({ inlineFrames: [] }));
    expect(result.current).toBeNull();
  });

  it("sends the innermost frame's address", () => {
    openFrame({ mode: INLINE_FRAME_MODES.RUN });
    const { result } = renderHook(() => useEditInNewRun());
    act(() => result.current!.edit());
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN,
      address: inlineAddress(RUN_BASE),
    });
  });
});
