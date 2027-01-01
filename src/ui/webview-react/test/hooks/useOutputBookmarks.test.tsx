import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useOutputBookmarkActions,
  useResolvedOutputBookmarks,
} from "@hooks/useOutputBookmarks";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  CLI_EVENT_TYPES,
  MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import { runViewAddress } from "../fixtures/viewAddresses";
import type { OutputRenderRow } from "@utils/outputRows";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";

const run = runViewAddress("bookmarks", "run-1");
const bookmark: OutputBookmark = {
  id: "bookmark-1",
  anchor: {
    sequence: 7,
    eventIndex: 0,
    eventType: CLI_EVENT_TYPES.TEXT,
    snippet: "hello",
  },
  color: "orange",
  createdAt: 1,
};

function textRow(key: string): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    sequence: 7,
    eventIndex: 0,
    event: { type: CLI_EVENT_TYPES.TEXT, data: { text: "hello world" } },
  } as OutputRenderRow;
}

describe("output bookmarks hooks", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    vi.mocked(getVsCodeApi().postMessage).mockClear();
  });

  it("sends add, rename, recolor, and remove to the shown root run", () => {
    useWorkflowStore
      .getState()
      .setOutputBookmarks(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        []
      );
    const { result } = renderHook(() => useOutputBookmarkActions());
    expect(result.current.canBookmark).toBe(true);
    act(() => {
      result.current.addBookmark({ anchor: bookmark.anchor });
      result.current.renameBookmark(bookmark.id, "Renamed");
      result.current.recolorBookmark(bookmark.id, "purple");
      result.current.removeBookmark(bookmark.id);
    });
    expect(getVsCodeApi().postMessage).toHaveBeenNthCalledWith(1, {
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run: { workflowKey: run.workflowKey, runRef: run.runRef },
      anchor: bookmark.anchor,
    });
    expect(getVsCodeApi().postMessage).toHaveBeenNthCalledWith(2, {
      type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      run: { workflowKey: run.workflowKey, runRef: run.runRef },
      id: bookmark.id,
      name: "Renamed",
    });
    expect(getVsCodeApi().postMessage).toHaveBeenNthCalledWith(3, {
      type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      run: { workflowKey: run.workflowKey, runRef: run.runRef },
      id: bookmark.id,
      color: "purple",
    });
    expect(getVsCodeApi().postMessage).toHaveBeenNthCalledWith(4, {
      type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
      run: { workflowKey: run.workflowKey, runRef: run.runRef },
      id: bookmark.id,
    });
  });

  it("uses the child address in a run-mode frame and disables read-only lists", () => {
    const child = {
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      child: [{ segment: "step-1", attempt: 1 }],
    } as never;
    useUiStore.setState({
      displayedViewAddress: {
        kind: "inline",
        workflowKey: run.workflowKey,
        base: run,
        inlinePath: ["step-1"],
        levels: [{ stepId: "step-1", attempt: 0 }],
      } as never,
      inlineFrames: [
        {
          mode: "run",
          address: {
            kind: "inline",
            workflowKey: run.workflowKey,
            base: run,
            inlinePath: ["step-1"],
          },
          depth: 1,
          selection: { attempt: 1 },
        } as never,
      ],
    });
    useWorkflowStore.getState().setOutputBookmarks(child, [], false);
    const { result } = renderHook(() => useOutputBookmarkActions());
    expect(result.current.canBookmark).toBe(true);
    act(() => result.current.removeBookmark(bookmark.id));
    expect(getVsCodeApi().postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
      run: child,
      id: bookmark.id,
    });
    act(() => useWorkflowStore.getState().setOutputBookmarks(child, [], true));
    expect(result.current.canBookmark).toBe(false);
    act(() => result.current.removeBookmark(bookmark.id));
    expect(getVsCodeApi().postMessage).toHaveBeenCalledTimes(1);
  });

  it("names the loaded run while another run is being opened", () => {
    const loaded = { workflowKey: run.workflowKey, runRef: run.runRef };
    useWorkflowStore.getState().setOutputBookmarks(loaded, []);
    useUiStore.setState({
      displayedViewAddress: runViewAddress("bookmarks", "run-2"),
    });
    const { result } = renderHook(() => useOutputBookmarkActions());
    act(() => result.current.addBookmark({ anchor: bookmark.anchor }));
    expect(getVsCodeApi().postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run: loaded,
      anchor: bookmark.anchor,
    });
  });

  it("memoizes resolved bookmarks and follows the row when its key changes", () => {
    useWorkflowStore.getState().setOutputBookmarks(run, [bookmark]);
    const rows = [textRow("queue:0:text:old")];
    const { result, rerender } = renderHook(
      ({ currentRows }) => useResolvedOutputBookmarks(currentRows),
      {
        initialProps: { currentRows: rows },
      }
    );
    const first = result.current;
    rerender({ currentRows: rows });
    expect(result.current).toBe(first);
    expect(result.current.byRowKey.get("queue:0:text:old")).toBe(bookmark);
    rerender({ currentRows: [textRow("queue:2:text:new")] });
    expect(result.current.byRowKey.has("queue:0:text:old")).toBe(false);
    expect(result.current.byRowKey.get("queue:2:text:new")).toBe(bookmark);
  });

  it("returns the same empty result without resolving rows when no bookmarks exist", () => {
    useWorkflowStore.getState().clearOutputBookmarks();
    const { result, rerender } = renderHook(
      ({ rows }) => useResolvedOutputBookmarks(rows),
      {
        initialProps: { rows: [] as OutputRenderRow[] },
      }
    );
    const first = result.current;
    rerender({ rows: [textRow("row")] });
    expect(result.current).toBe(first);
    expect(first.byRowKey.size).toBe(0);
    expect(first.unresolved).toEqual([]);
  });
});
