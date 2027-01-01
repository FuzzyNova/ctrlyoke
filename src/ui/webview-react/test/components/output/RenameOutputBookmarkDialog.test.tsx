import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenameOutputBookmarkDialog } from "@components/output/RenameOutputBookmarkDialog";
import { useWorkflowStore } from "@store/workflowStore";
import { useOutputBookmarkRenameStore } from "@store/outputBookmarkRenameStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  CLI_EVENT_TYPES,
  MESSAGE_TYPES,
  OUTPUT_BOOKMARK_LIMITS,
} from "@root/types/DashboardConstants";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { runViewAddress } from "../../fixtures/viewAddresses";

const address = runViewAddress("bookmarks", "run-1");
const run = { workflowKey: address.workflowKey, runRef: address.runRef };
const bookmark: OutputBookmark = {
  id: "bookmark-1",
  anchor: { sequence: 7, eventIndex: 0, eventType: CLI_EVENT_TYPES.TEXT },
  name: "Sudo list",
  color: "orange",
  createdAt: 1,
};

describe("RenameOutputBookmarkDialog", () => {
  const post = () => vi.mocked(getVsCodeApi().postMessage);
  const input = () => screen.getByRole<HTMLInputElement>("textbox");
  const open = () => {
    render(<RenameOutputBookmarkDialog />);
    act(() => useOutputBookmarkRenameStore.getState().open(bookmark.id));
  };
  const type = (value: string) =>
    fireEvent.change(input(), { target: { value } });
  const pressEnter = () => fireEvent.submit(input().closest("form")!);

  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.getState().setOutputBookmarks(run, [bookmark]);
    useOutputBookmarkRenameStore.getState().close();
    post().mockClear();
  });

  afterEach(() => cleanup());

  it("opens with the name focused, selected, and length-limited", () => {
    open();
    expect(input()).toHaveFocus();
    expect(input().value).toBe("Sudo list");
    expect(input().selectionStart).toBe(0);
    expect(input().selectionEnd).toBe("Sudo list".length);
    expect(input().maxLength).toBe(OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS);
    // Enter submits the form through its one submit button.
    expect(
      screen.getByRole("button", { name: "Save" }).getAttribute("form")
    ).toBe(input().closest("form")!.id);
  });

  it("saves the trimmed name on Enter and closes", () => {
    open();
    type("  Restart steps  ");
    pressEnter();
    expect(post()).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      run,
      id: bookmark.id,
      name: "Restart steps",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("saves nothing for an empty name", () => {
    open();
    type("   ");
    pressEnter();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(post()).not.toHaveBeenCalled();
  });

  it("cancels on Escape", () => {
    open();
    type("Something else");
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post()).not.toHaveBeenCalled();
  });

  it("closes when the bookmark is removed elsewhere, and stays closed", () => {
    open();
    act(() => useWorkflowStore.getState().setOutputBookmarks(run, []));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useOutputBookmarkRenameStore.getState().bookmarkId).toBeNull();
    act(() => useWorkflowStore.getState().setOutputBookmarks(run, [bookmark]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
