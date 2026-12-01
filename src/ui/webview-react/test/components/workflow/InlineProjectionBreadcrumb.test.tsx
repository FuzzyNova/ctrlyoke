import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { InlineProjectionBreadcrumb } from "../../../components/workflow/InlineProjectionBreadcrumb";
import { useUiStore } from "@store/uiStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import { useWorkflowStore } from "@store/workflowStore";
import {
  advanceInlineStash,
  dropInlineUndoStash,
} from "@utils/inlineUndoStash";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

function frame(depth: number, label: string): InlineProjectionViewFrame {
  return {
    depth,
    address: null,
    committed: true,
    label,
    summary: `Inline workflow: ${label}`,
  };
}

describe("InlineProjectionBreadcrumb", () => {
  let postMessage: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    useUiStore.getState().resetUi();
    useWorkflowStore.getState().resetWorkflow();
    dropInlineUndoStash();
    postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
  });

  afterEach(() => {
    postMessage.mockRestore();
  });

  it("renders nothing without frames", () => {
    const { container } = render(<InlineProjectionBreadcrumb />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows Parent then each frame label exactly as the host published it", () => {
    useUiStore.setState({
      inlineFrames: [frame(1, "Step 3"), frame(2, "Review pass")],
    });
    render(<InlineProjectionBreadcrumb />);

    const nav = screen.getByRole("navigation", {
      name: "Inline workflow breadcrumb",
    });
    const items = nav.querySelectorAll("li");
    expect(Array.from(items).map((item) => item.textContent)).toEqual([
      "Parent",
      "›Step 3",
      "›Review pass",
    ]);
    // Only the frame on screen is the current page, and it is not a button.
    expect(screen.getByText("Review pass")).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(
      screen.queryByRole("button", { name: "Review pass" })
    ).not.toBeInTheDocument();
  });

  it("names the root after the workflow the frames hang from", () => {
    useWorkflowStore.setState({ workflowName: "Release", fileName: "b" });
    advanceInlineStash({ prevDepth: 0, nextDepth: 1, sameEpoch: false });
    useUiStore.setState({ inlineFrames: [frame(1, "Verify")] });
    render(<InlineProjectionBreadcrumb />);

    const items = screen
      .getByRole("navigation", { name: "Inline workflow breadcrumb" })
      .querySelectorAll("li");
    expect(Array.from(items).map((item) => item.textContent)).toEqual([
      "Release",
      "›Verify",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Back to Release" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
  });

  it("Back pops exactly one frame", () => {
    useUiStore.setState({
      inlineFrames: [frame(1, "Step 3"), frame(2, "Review pass")],
    });
    render(<InlineProjectionBreadcrumb />);

    fireEvent.click(screen.getByRole("button", { name: "Back to Step 3" }));

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 1,
    });
  });

  it("Back from the first frame returns to the parent", () => {
    useUiStore.setState({ inlineFrames: [frame(1, "Step 3")] });
    render(<InlineProjectionBreadcrumb />);

    fireEvent.click(screen.getByRole("button", { name: "Back to Parent" }));

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
  });

  it("a segment jumps to its level: Parent is 0, a frame is its depth", () => {
    useUiStore.setState({
      inlineFrames: [
        frame(1, "Step 3"),
        frame(2, "Step 2"),
        frame(3, "Final Step"),
      ],
    });
    render(<InlineProjectionBreadcrumb />);

    fireEvent.click(screen.getByRole("button", { name: "Parent" }));
    fireEvent.click(screen.getByRole("button", { name: "Step 3" }));

    expect(postMessage).toHaveBeenNthCalledWith(1, {
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 0,
    });
    expect(postMessage).toHaveBeenNthCalledWith(2, {
      type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      toDepth: 1,
    });
  });

  it("follows the host's publish: closing frames in the store updates the trail", () => {
    useUiStore.setState({
      inlineFrames: [frame(1, "Step 3"), frame(2, "Step 2")],
    });
    render(<InlineProjectionBreadcrumb />);
    act(() => useUiStore.setState({ inlineFrames: [frame(1, "Step 3")] }));
    expect(screen.queryByText("Step 2")).not.toBeInTheDocument();
    expect(screen.getByText("Step 3")).toHaveAttribute("aria-current", "page");
  });
});
