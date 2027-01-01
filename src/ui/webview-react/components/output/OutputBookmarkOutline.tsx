import React from "react";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { OUTPUT_BOOKMARK_COLOR_STYLES } from "@utils/outputBookmarkColors";
import { getOutputBookmarkName } from "@utils/outputBookmarkMenu";
import { Icon } from "../shared/Icon";

/**
 * Decorative bookmark frame. It is positioned inside its row and has no hit
 * area. It has no z-index: being the row's last child already puts it over the
 * content, and the pinned step header must stay on top of it.
 */
export const OutputBookmarkOutline: React.FC<{
  bookmark: OutputBookmark;
}> = ({ bookmark }) => {
  const color = OUTPUT_BOOKMARK_COLOR_STYLES[bookmark.color].cssColor;
  return (
    <>
      <span className="sr-only" role="note">
        Bookmarked: {getOutputBookmarkName(bookmark)}
      </span>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute"
        data-output-bookmark-outline="true"
        style={{
          top: 4,
          right: 4,
          bottom: 4,
          left: 5,
          border: `2px solid ${color}`,
        }}
      >
        <Icon
          name="bookmark"
          className="absolute right-0 top-0"
          // Small enough to clear the text of a button in the row's corner,
          // such as Show full command.
          style={{ color, fontSize: 10 }}
        />
      </div>
    </>
  );
};
