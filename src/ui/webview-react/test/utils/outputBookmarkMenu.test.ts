import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildOutputBookmarkEditEntries,
  getOutputBookmarkName,
} from "@utils/outputBookmarkMenu";
import { useOutputBookmarkRenameStore } from "@store/outputBookmarkRenameStore";
import {
  isDividerEntry,
  isSubmenuEntry,
  type ContextMenuItem,
} from "@components/shared/ContextMenu";
import { CLI_EVENT_TYPES } from "@root/types/DashboardConstants";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";

const bookmark: OutputBookmark = {
  id: "bookmark-1",
  anchor: {
    sequence: 7,
    eventIndex: 0,
    eventType: CLI_EVENT_TYPES.TEXT,
    snippet: "Run these as sudo",
  },
  color: "red",
  createdAt: 1,
};

describe("output bookmark menu entries", () => {
  beforeEach(() => useOutputBookmarkRenameStore.getState().close());

  it("needs no output row, so another surface can show the same entries", () => {
    const removeBookmark = vi.fn();
    const entries = buildOutputBookmarkEditEntries(bookmark, {
      recolorBookmark: vi.fn(),
      removeBookmark,
    });
    expect(
      entries.map((entry) => (isDividerEntry(entry) ? "-" : entry.label))
    ).toEqual(["Rename", "Color", "Remove"]);
    expect(isSubmenuEntry(entries[1])).toBe(true);
    (entries[0] as ContextMenuItem).onClick();
    expect(useOutputBookmarkRenameStore.getState().bookmarkId).toBe(
      bookmark.id
    );
    (entries[2] as ContextMenuItem).onClick();
    expect(removeBookmark).toHaveBeenCalledWith(bookmark.id);
  });

  it("names a bookmark from its name, else its snippet, else a label", () => {
    expect(getOutputBookmarkName({ ...bookmark, name: "Mine" })).toBe("Mine");
    expect(getOutputBookmarkName(bookmark)).toBe("Run these as sudo");
    expect(
      getOutputBookmarkName({
        ...bookmark,
        anchor: { ...bookmark.anchor, snippet: undefined },
      })
    ).toBe("Bookmark");
  });
});
