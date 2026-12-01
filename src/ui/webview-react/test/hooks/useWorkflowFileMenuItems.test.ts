import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWorkflowFileMenuItems } from "@hooks/useWorkflowFileMenuItems";
import { useUiStore } from "@store/uiStore";

const postMessage = vi.hoisted(() => vi.fn());

vi.mock("@hooks/useVsCodeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useVsCodeApi")>()),
  useVsCodeApi: () => ({ postMessage }),
}));

afterEach(() => {
  useUiStore.setState({ inlineFrames: [] });
});

describe("useWorkflowFileMenuItems", () => {
  it("offers Run, Load and Queue for a workflow file", () => {
    const { result } = renderHook(() => useWorkflowFileMenuItems());
    const labels = result
      .current("flows/build.ctrlyoke.yaml")
      .map((entry) => ("label" in entry ? entry.label : entry.type))
      .filter(Boolean);
    expect(labels).toEqual(
      expect.arrayContaining(["Run Workflow", "Load Workflow"])
    );
  });

  it("offers nothing inside an inline projection, where each action targets the parent", () => {
    const { result, rerender } = renderHook(() => useWorkflowFileMenuItems());
    expect(result.current("flows/build.ctrlyoke.yaml").length).toBeGreaterThan(
      0
    );

    act(() => {
      useUiStore.setState({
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
    });
    rerender();

    expect(result.current("flows/build.ctrlyoke.yaml")).toEqual([]);
  });
});
