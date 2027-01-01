import { useCallback, useMemo } from "react";
import { MESSAGE_TYPES } from "@/types/messages";
import type {
  AddOutputBookmark,
  OutputBookmark,
  UpdateOutputBookmark,
} from "@root/types/OutputBookmarkTypes";
import type { OutputRenderRow } from "@utils/outputRows";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { shownRunAddressOfView } from "@utils/inlineAddressNavigation";
import { sendMessage } from "@messaging/sendMessage";
import { resolveRowBookmarks } from "@utils/outputBookmarkRows";

export interface ResolvedOutputBookmarks {
  byRowKey: ReadonlyMap<string, OutputBookmark>;
  unresolved: readonly OutputBookmark[];
}

const EMPTY_RESOLVED_OUTPUT_BOOKMARKS: ResolvedOutputBookmarks = {
  byRowKey: new Map(),
  unresolved: [],
};

/** Resolve the host-owned bookmarks against the current output rows. */
export function useResolvedOutputBookmarks(
  rows: readonly OutputRenderRow[]
): ResolvedOutputBookmarks {
  const bookmarks = useWorkflowStore((state) => state.outputBookmarks);
  return useMemo(() => {
    if (bookmarks.length === 0) return EMPTY_RESOLVED_OUTPUT_BOOKMARKS;
    const resolvedRows = resolveRowBookmarks(
      bookmarks.map((bookmark) => bookmark.anchor),
      rows
    );
    const byRowKey = new Map<string, OutputBookmark>();
    const unresolved: OutputBookmark[] = [];
    resolvedRows.forEach((row, index) => {
      const bookmark = bookmarks[index];
      if (row) byRowKey.set(row.key, bookmark);
      else unresolved.push(bookmark);
    });
    return { byRowKey, unresolved };
  }, [bookmarks, rows]);
}

/** Host-mediated mutations for the run currently shown by the dashboard. */
export function useOutputBookmarkActions() {
  const displayedViewAddress = useUiStore(
    (state) => state.displayedViewAddress
  );
  const inlineFrames = useUiStore((state) => state.inlineFrames);
  const runAddress = useMemo(
    () => shownRunAddressOfView(displayedViewAddress, inlineFrames) ?? null,
    [displayedViewAddress, inlineFrames]
  );
  const bookmarksReadOnly = useWorkflowStore(
    (state) => state.outputBookmarksReadOnly
  );
  const canBookmark = runAddress !== null && !bookmarksReadOnly;

  const addBookmark = useCallback(
    (bookmark: AddOutputBookmark) => {
      if (!canBookmark || !runAddress) return;
      sendMessage(MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK, {
        run: runAddress,
        ...bookmark,
      });
    },
    [canBookmark, runAddress]
  );
  const renameBookmark = useCallback(
    (id: string, name: string) => {
      if (!canBookmark || !runAddress) return;
      sendMessage(MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK, {
        run: runAddress,
        id,
        name,
      });
    },
    [canBookmark, runAddress]
  );
  const recolorBookmark = useCallback(
    (id: string, color: UpdateOutputBookmark["color"]) => {
      if (!canBookmark || !runAddress) return;
      sendMessage(MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK, {
        run: runAddress,
        id,
        color,
      });
    },
    [canBookmark, runAddress]
  );
  const removeBookmark = useCallback(
    (id: string) => {
      if (!canBookmark || !runAddress) return;
      sendMessage(MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK, {
        run: runAddress,
        id,
      });
    },
    [canBookmark, runAddress]
  );

  return {
    canBookmark,
    addBookmark,
    renameBookmark,
    recolorBookmark,
    removeBookmark,
  };
}
