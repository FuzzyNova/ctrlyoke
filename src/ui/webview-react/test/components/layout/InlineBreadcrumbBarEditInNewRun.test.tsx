import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineBreadcrumbBar } from "@components/layout/InlineBreadcrumbBar";
import { useUiStore } from "@store/uiStore";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

const postMessage = vi.fn();

const ADDRESS = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: {
    workflowKey: "wf" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: "run-1" as never,
  },
  inlinePath: ["step-1"],
  levels: [{ attempt: 2 }],
} as never;

function openFrame(mode: "definition" | "run"): void {
  useUiStore.setState({
    inlineFrames: [
      {
        depth: 1,
        address: ADDRESS,
        committed: true,
        label: "Verify",
        summary: "Inline workflow",
        mode,
      },
    ],
    inlineProjectionReadOnly: {
      reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
      message: "started",
    },
  });
}

describe("InlineBreadcrumbBar: Edit in a new run", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
  });

  afterEach(cleanup);

  const button = () =>
    screen.queryByRole("button", {
      name: INLINE_PROJECTION_UI_TEXT.EDIT_IN_NEW_RUN_LABEL,
    });

  it("sends the run-mode frame's own address, levels included", () => {
    openFrame(INLINE_FRAME_MODES.RUN);
    render(<InlineBreadcrumbBar />);

    fireEvent.click(button()!);

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN,
      address: ADDRESS,
    });
  });

  it("is left to the read-only banner in a definition-mode frame", () => {
    openFrame(INLINE_FRAME_MODES.DEFINITION);
    render(<InlineBreadcrumbBar />);

    expect(button()).not.toBeInTheDocument();
  });
});
