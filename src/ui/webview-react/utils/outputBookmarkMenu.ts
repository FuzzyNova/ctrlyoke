/** The menu entries for output bookmarks. */
import type { ContextMenuEntry } from "@components/shared/ContextMenu";
import {
  OUTPUT_BOOKMARK_COLORS,
  OUTPUT_BOOKMARK_LIMITS,
  OUTPUT_BOOKMARK_REFUSALS,
  type OutputBookmarkColor,
  type OutputBookmarkRefusal,
} from "@root/types/DashboardConstants";
import type {
  AddOutputBookmark,
  OutputBookmark,
} from "@root/types/OutputBookmarkTypes";
import { capAtCharBoundary } from "@root/utils/TextUtils";
import { useOutputBookmarkRenameStore } from "@store/outputBookmarkRenameStore";
import { OUTPUT_BOOKMARK_COLOR_STYLES } from "./outputBookmarkColors";
import { getRowBookmarkAnchor } from "./outputBookmarkRows";
import type { OutputRenderRow } from "./outputRows";

const REFUSAL_TITLES: Readonly<Record<OutputBookmarkRefusal, string>> = {
  [OUTPUT_BOOKMARK_REFUSALS.LIVE_STATUS]:
    "Live status messages can't be bookmarked",
  [OUTPUT_BOOKMARK_REFUSALS.NOT_RECORDED]:
    "Not in the run's history yet. Try again later, or open the run again.",
  [OUTPUT_BOOKMARK_REFUSALS.CHILD_RUN]: "Open the child run to bookmark this",
  [OUTPUT_BOOKMARK_REFUSALS.UNSUPPORTED_ROW]:
    "This kind of line can't be bookmarked",
};

export const OUTPUT_BOOKMARK_MENU_TITLES = {
  NO_RUN: "There is no run on screen",
  READ_ONLY:
    "A newer ctrlyoke saved these bookmarks. Update ctrlyoke to change them.",
  NO_ROW: "No event under the pointer",
} as const;

/** What a bookmark is called on screen. A name is optional in the file. */
export function getOutputBookmarkName(bookmark: OutputBookmark): string {
  return (
    bookmark.name ||
    capAtCharBoundary(
      bookmark.anchor.snippet ?? "",
      OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS
    ) ||
    "Bookmark"
  );
}

export interface OutputBookmarkEditActions {
  recolorBookmark: (id: string, color: OutputBookmarkColor) => void;
  removeBookmark: (id: string) => void;
}

/** **Rename**, **Color**, and **Remove** for one bookmark. */
export function buildOutputBookmarkEditEntries(
  bookmark: OutputBookmark,
  { recolorBookmark, removeBookmark }: OutputBookmarkEditActions
): ContextMenuEntry[] {
  return [
    {
      label: "Rename",
      icon: "codicon-edit",
      disabled: false,
      onClick: () => useOutputBookmarkRenameStore.getState().open(bookmark.id),
    },
    {
      label: "Color",
      icon: "codicon-symbol-color",
      disabled: false,
      submenu: Object.values(OUTPUT_BOOKMARK_COLORS).map((color) => ({
        label: OUTPUT_BOOKMARK_COLOR_STYLES[color].label,
        icon: "codicon-circle-filled",
        iconColor: OUTPUT_BOOKMARK_COLOR_STYLES[color].cssColor,
        disabled: false,
        radio: true,
        checked: bookmark.color === color,
        onClick: () => recolorBookmark(bookmark.id, color),
      })),
    },
    {
      label: "Remove",
      icon: "codicon-trash",
      disabled: false,
      onClick: () => removeBookmark(bookmark.id),
    },
  ];
}

interface OutputBookmarkEntryOptions {
  /** The row under the pointer. */
  row: OutputRenderRow | undefined;
  /** The bookmark already on that row. */
  bookmark: OutputBookmark | undefined;
  /** Whether a run's bookmark list is loaded. */
  hasRun: boolean;
  readOnly: boolean;
  actions: OutputBookmarkEditActions & {
    addBookmark: (bookmark: AddOutputBookmark) => void;
  };
}

/**
 * The output menu's **Bookmark Event** item: it adds one at once, opens the edit
 * entries for an existing one, or says why neither is possible.
 */
export function buildOutputBookmarkEntry({
  row,
  bookmark,
  hasRun,
  readOnly,
  actions,
}: OutputBookmarkEntryOptions): ContextMenuEntry {
  const item = { label: "Bookmark Event", icon: "codicon-bookmark" };
  const unavailable = (disabledTitle: string): ContextMenuEntry => ({
    ...item,
    disabled: true,
    disabledTitle,
    onClick: () => {},
  });

  if (!hasRun) return unavailable(OUTPUT_BOOKMARK_MENU_TITLES.NO_RUN);
  if (readOnly) return unavailable(OUTPUT_BOOKMARK_MENU_TITLES.READ_ONLY);
  if (!row) return unavailable(OUTPUT_BOOKMARK_MENU_TITLES.NO_ROW);
  if (bookmark) {
    return {
      ...item,
      disabled: false,
      submenu: buildOutputBookmarkEditEntries(bookmark, actions),
    };
  }
  const { anchor, defaultName, refusal } = getRowBookmarkAnchor(row);
  if (refusal !== undefined) return unavailable(REFUSAL_TITLES[refusal]);
  return {
    ...item,
    disabled: false,
    title: "Mark this event so you can find it again",
    onClick: () => actions.addBookmark({ anchor, name: defaultName }),
  };
}
