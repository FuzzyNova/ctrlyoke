import React, { useCallback, useMemo, useState } from "react";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { useOutputBookmarkActions } from "@hooks/useOutputBookmarks";
import {
  buildOutputBookmarkEditEntries,
  getOutputBookmarkName,
} from "@utils/outputBookmarkMenu";
import { OUTPUT_BOOKMARK_COLOR_STYLES } from "@utils/outputBookmarkColors";
import {
  groupOutputMinimapMarkers,
  OUTPUT_MINIMAP_FLAG_SIZES,
  type OutputMinimapMarkerGroup,
} from "@utils/outputMinimapMarkers";
import {
  ContextMenu,
  contextMenuAnchorFor,
  type ContextMenuAnchor,
} from "../shared/ContextMenu";
import { Icon } from "../shared/Icon";
import { OutputMinimapPopup } from "./OutputMinimapPopup";

export interface MinimapBookmark {
  /** The bookmark's id. */
  key: string;
  bookmark: OutputBookmark;
  /** 0–1 fraction of the shared content height. */
  scrollFraction: number;
  /** The event is hidden; the flag sits on the row standing in for it. */
  dimmed: boolean;
}

/** Step markers and flags share the rail's one pinned popup. */
const pinKeyOf = (groupKey: string) => `bookmark:${groupKey}`;

const colorOf = ({ bookmark }: MinimapBookmark) =>
  OUTPUT_BOOKMARK_COLOR_STYLES[bookmark.color].cssColor;

const goToLabel = ({ bookmark }: MinimapBookmark) =>
  `Go to bookmark: ${getOutputBookmarkName(bookmark)}`;

interface BookmarkFlagProps {
  group: OutputMinimapMarkerGroup<MinimapBookmark>;
  railHeightPx: number;
  isPinned: boolean;
  onTogglePin: (pinKey: string) => void;
  onDismissPin: () => void;
  onBookmarkClick?: (bookmarkId: string) => void;
  /** Absent in a read-only list: there is nothing to offer. */
  onOpenActions?: (bookmarkId: string, trigger: Element) => void;
}

/** One flag, standing for one bookmark or for several too close to separate. */
const BookmarkFlag: React.FC<BookmarkFlagProps> = ({
  group,
  railHeightPx,
  isPinned,
  onTogglePin,
  onDismissPin,
  onBookmarkClick,
  onOpenActions,
}) => {
  const { members } = group;
  const lead = members[0];
  const isGroup = members.length > 1;
  const pinKey = pinKeyOf(group.key);
  const label = isGroup
    ? `${members.length} bookmarks: ${members
        .map(({ bookmark }) => getOutputBookmarkName(bookmark))
        .join(", ")}`
    : goToLabel(lead);

  return (
    <OutputMinimapPopup
      label={
        isGroup
          ? `${members.length} bookmarks`
          : `Bookmark ${getOutputBookmarkName(lead.bookmark)}`
      }
      // Reaches 6px left of the rail, inside the output rows' right padding,
      // and covers only part of the step pills' track.
      className={`right-[calc(var(--cy-output-minimap-width)-4px)] ${
        members.every((member) => member.dimmed) ? "opacity-50" : ""
      }`}
      isGroup={isGroup}
      isPinned={isPinned}
      onDismissPin={onDismissPin}
      railHeightPx={railHeightPx}
      topPx={group.topPx}
      bottomPx={group.bottomPx}
      scrollFraction={lead.scrollFraction}
      unmeasuredHeightPx={OUTPUT_MINIMAP_FLAG_SIZES.pillPx}
      closesOnEscape
      heading={isGroup ? `${members.length} bookmarks` : undefined}
      rows={members.map((member) => {
        const name = getOutputBookmarkName(member.bookmark);
        const title = (
          <>
            <Icon
              name="bookmark"
              className="codicon-sm"
              style={{ color: colorOf(member) }}
            />
            <span className="max-w-48 truncate">{name}</span>
          </>
        );
        return (
          <div
            key={member.key}
            className={`flex items-center gap-2 text-xxs leading-tight text-foreground ${
              isGroup && member.dimmed ? "opacity-60" : ""
            }`}
          >
            {isGroup ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onBookmarkClick?.(member.key);
                }}
                style={{ touchAction: "manipulation" }}
                aria-label={goToLabel(member)}
                title={name}
                className="flex items-center gap-1 font-semibold hover:text-link-fg focus:outline-hidden focus-visible:underline"
              >
                {title}
              </button>
            ) : (
              <span className="flex items-center gap-1 font-semibold">
                {title}
              </span>
            )}
            {onOpenActions && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  // Pinned, the popup is still there when the menu closes.
                  if (!isPinned) onTogglePin(pinKey);
                  onOpenActions(member.key, e.currentTarget);
                }}
                style={{ touchAction: "manipulation" }}
                aria-haspopup="menu"
                aria-label={`Actions for bookmark: ${name}`}
                title="Rename, color, or remove"
                className="ml-auto flex items-center text-description-fg hover:text-foreground focus:outline-hidden focus-visible:ring-1 focus-visible:ring-focus-border"
              >
                <Icon name="ellipsis" />
              </button>
            )}
          </div>
        );
      })}
    >
      {(isOpen) => (
        <button
          type="button"
          data-minimap-anchor
          data-minimap-bookmark-flag
          onClick={(e) => {
            e.stopPropagation();
            // A group opens its list; a lone flag goes straight there.
            if (!isGroup) onBookmarkClick?.(lead.key);
            onTogglePin(pinKey);
          }}
          aria-label={label}
          aria-expanded={isOpen}
          style={{ touchAction: "manipulation" }}
          className="h-full w-2.5 shrink-0 focus:outline-hidden focus-visible:ring-1 focus-visible:ring-focus-border"
        >
          <span
            aria-hidden="true"
            className="block h-full w-full"
            style={{
              backgroundColor: colorOf(lead),
              clipPath: "polygon(0 0, 100% 0, 100% 100%, 0 100%, 35% 50%)",
            }}
          />
        </button>
      )}
    </OutputMinimapPopup>
  );
};

interface OutputMinimapBookmarkFlagsProps {
  bookmarks: readonly MinimapBookmark[];
  railHeightPx: number;
  pinnedKey: string | null;
  onTogglePin: (pinKey: string) => void;
  onDismissPin: () => void;
  onBookmarkClick?: (bookmarkId: string) => void;
}

/** The rail's bookmark layer. */
export const OutputMinimapBookmarkFlags: React.FC<
  OutputMinimapBookmarkFlagsProps
> = ({
  bookmarks,
  railHeightPx,
  pinnedKey,
  onTogglePin,
  onDismissPin,
  onBookmarkClick,
}) => {
  const { canBookmark, recolorBookmark, removeBookmark } =
    useOutputBookmarkActions();
  // Held here so the menu outlives the popup it was opened from.
  const [menu, setMenu] = useState<
    (ContextMenuAnchor & { bookmarkId: string }) | null
  >(null);
  const openActions = useCallback((bookmarkId: string, trigger: Element) => {
    setMenu({
      bookmarkId,
      ...contextMenuAnchorFor(trigger, { alignEnd: true }),
    });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const groups = useMemo(
    () =>
      groupOutputMinimapMarkers(
        bookmarks,
        railHeightPx,
        OUTPUT_MINIMAP_FLAG_SIZES
      ),
    [bookmarks, railHeightPx]
  );
  const menuBookmark = bookmarks.find(
    ({ key }) => key === menu?.bookmarkId
  )?.bookmark;

  return (
    <>
      {groups.map((group) => (
        <BookmarkFlag
          key={group.key}
          group={group}
          railHeightPx={railHeightPx}
          isPinned={pinnedKey === pinKeyOf(group.key)}
          onTogglePin={onTogglePin}
          onDismissPin={onDismissPin}
          onBookmarkClick={onBookmarkClick}
          onOpenActions={canBookmark ? openActions : undefined}
        />
      ))}
      {menu && menuBookmark && canBookmark && (
        <ContextMenu
          {...menu}
          label="Bookmark"
          items={buildOutputBookmarkEditEntries(menuBookmark, {
            recolorBookmark,
            removeBookmark,
          })}
          onClose={closeMenu}
        />
      )}
    </>
  );
};
