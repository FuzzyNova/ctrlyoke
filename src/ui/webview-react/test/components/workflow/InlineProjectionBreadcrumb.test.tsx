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
import {
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  InlinePath,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";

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

  describe("over a run (design §3)", () => {
    const BASE = {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1",
    } as unknown as Extract<WorkflowViewAddress, { kind: "run" }>;

    function runFrame(
      depth: number,
      path: string[],
      extra: Partial<InlineProjectionViewFrame>
    ): InlineProjectionViewFrame {
      return {
        depth,
        address: {
          workflowKey: BASE.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
          base: BASE,
          inlinePath: path as unknown as InlinePath,
          ...(depth > 1 ? { levels: [{ attempt: 2 }] } : {}),
        },
        committed: true,
        label: `Step ${depth}`,
        summary: "s",
        mode: INLINE_FRAME_MODES.RUN,
        ...extra,
      };
    }

    it("names the root the way the host built it and suffixes the attempt once there is more than one", () => {
      useUiStore.setState({
        inlineBaseLabel: "Release — Run 7",
        inlineFrames: [
          runFrame(1, ["a"], {
            selection: { attempt: 2 },
            attempts: [1, 2],
          }),
          runFrame(2, ["a", "p1"], {
            selection: { attempt: 1 },
            attempts: [1],
          }),
        ],
      });
      render(<InlineProjectionBreadcrumb />);

      const items = screen
        .getByRole("navigation", { name: "Inline workflow breadcrumb" })
        .querySelectorAll("li");
      expect(Array.from(items).map((item) => item.textContent)).toEqual([
        "Release — Run 7",
        "›Step 1 #2",
        "›Step 2",
      ]);
      // Back names the level above, attempt suffix included.
      fireEvent.click(
        screen.getByRole("button", { name: "Back to Step 1 #2" })
      );
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
        toDepth: 1,
      });
    });

    it("labels a finalStep level with its pass", () => {
      useUiStore.setState({
        inlineFrames: [
          runFrame(1, ["finalStep"], {
            label: "Verify",
            selection: { pass: 2, attempt: 1 },
            passes: [1, 2],
            attempts: [1],
          }),
        ],
      });
      render(<InlineProjectionBreadcrumb />);
      expect(
        screen.getByText("Verify (Final Step Pass 2)")
      ).toBeInTheDocument();
    });

    it("picking another attempt opens that level with the selection changed and deeper levels cut off", () => {
      useUiStore.setState({
        inlineFrames: [
          runFrame(1, ["a"], { selection: { attempt: 1 }, attempts: [1, 2] }),
          runFrame(2, ["a", "p1"], {
            selection: { attempt: 1 },
            attempts: [1, 3],
          }),
        ],
      });
      render(<InlineProjectionBreadcrumb />);

      // The first frame's picker: attempt 2 of the level-1 step.
      fireEvent.click(
        screen.getAllByRole("button", {
          name: "Choose another run of this step",
        })[0]
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Attempt 2" }));

      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
        address: expect.objectContaining({
          kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
          inlinePath: ["a"],
          levels: [{ attempt: 2 }],
        }),
      });
    });

    it("picking a pass of a finalStep keeps the path and selects the pass", () => {
      useUiStore.setState({
        inlineFrames: [
          runFrame(1, ["finalStep"], {
            selection: { pass: 2, attempt: 1 },
            passes: [1, 2],
            attempts: [1],
          }),
        ],
      });
      render(<InlineProjectionBreadcrumb />);
      fireEvent.click(
        screen.getByRole("button", { name: "Choose another run of this step" })
      );
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Final Step Pass 1" })
      );
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
        address: expect.objectContaining({
          inlinePath: ["finalStep"],
          levels: [{ pass: 1 }],
        }),
      });
    });

    it("offers no picker for a level with one attempt", () => {
      useUiStore.setState({
        inlineFrames: [
          runFrame(1, ["a"], { selection: { attempt: 1 }, attempts: [1] }),
        ],
      });
      render(<InlineProjectionBreadcrumb />);
      expect(
        screen.queryByRole("button", {
          name: "Choose another run of this step",
        })
      ).not.toBeInTheDocument();
    });
  });
});
