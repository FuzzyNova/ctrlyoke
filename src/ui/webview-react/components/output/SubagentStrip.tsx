import React, { useCallback } from "react";
import { formatSubagentShortHandle } from "@root/utils/SubagentAttribution";
import { SUBAGENT_LABEL_HEIGHT } from "@utils/outputRows";
import { SUBAGENT_LABEL_PREFIX } from "./SubagentSpawnOutput";

interface SubagentStripProps {
  label: string;
  /** `assignSubagentOrdinals` ordinal (`3`, `3.1`), shown as `#3`. */
  ordinal?: string;
  /** The subagent's output is hidden: the button shows it again. */
  hidden?: boolean;
  /** Called with the new hidden state; the button is omitted without it. */
  onHiddenChange?: (hidden: boolean) => void;
  /** The pinned copy above the stream carries no buttons. */
  isStickyCopy?: boolean;
  className?: string;
}

/**
 * The header line of a subagent's run of rows: name, handle and a Hide/Show
 * toggle. One fixed height (`SUBAGENT_LABEL_HEIGHT`, what the row estimate
 * adds for `showLabel`), so toggling never changes the line's own height.
 */
export const SubagentStrip: React.FC<SubagentStripProps> = ({
  label,
  ordinal,
  hidden = false,
  onHiddenChange,
  isStickyCopy = false,
  className = "",
}) => {
  const handleClick = useCallback(
    () => onHiddenChange?.(!hidden),
    [hidden, onHiddenChange]
  );
  return (
    <div
      className={`flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-xs text-description-fg ${className}`}
      style={{ height: `${SUBAGENT_LABEL_HEIGHT}px` }}
      data-subagent-strip="true"
    >
      <span className="min-w-0 truncate">
        {SUBAGENT_LABEL_PREFIX}
        {label}
      </span>
      {ordinal !== undefined && (
        <span className="shrink-0">{formatSubagentShortHandle(ordinal)}</span>
      )}
      {hidden && <span className="shrink-0">· hidden</span>}
      {onHiddenChange && !isStickyCopy && (
        <button
          type="button"
          className="shrink-0 rounded-sm px-1 text-xs leading-4 text-link-fg hover:bg-toolbar-hover-bg hover:text-link-active-fg"
          aria-label={
            hidden
              ? `Show subagent ${label}`
              : `Hide output of subagent ${label}`
          }
          onClick={handleClick}
        >
          {hidden ? "Show subagent" : "Hide"}
        </button>
      )}
    </div>
  );
};
