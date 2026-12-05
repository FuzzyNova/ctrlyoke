import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ContentPreviewModal } from "@components/shared/ContentPreviewModal";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";

describe("ContentPreviewModal", () => {
  afterEach(() => {
    act(() => {
      useUiStore.getState().setContentPreviewModal(null);
      useWorkspaceViewerStore.setState({ isOpen: false });
    });
  });

  const openPreview = () =>
    act(() => {
      useUiStore.getState().setContentPreviewModal({
        title: "$previous — Prior Context",
        content: "<priorContext />",
        language: "xml",
        ref: "previous",
      });
    });

  // The viewer sits at the drawer layer, so the ordinary modal layer covers
  // it: a preview opened from a chip inside the viewer needs no special layer.
  it("uses the normal modal layer even while the workspace viewer is open", () => {
    useWorkspaceViewerStore.setState({ isOpen: true });
    render(<ContentPreviewModal />);
    openPreview();
    expect(document.querySelector(".z-modal")).not.toBeNull();
  });
});
