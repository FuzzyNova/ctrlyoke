import React from "react";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { INLINE_PARENT_LABEL, inlineParentName } from "@utils/inlineUndoStash";
import { Icon } from "../shared/Icon";

interface InlineProjectionBreadcrumbProps {
  className?: string;
}

/**
 * The header's title while an inline workflow is open (design §1): `Parent ›
 * <frame label> › …` in place of the workflow switcher, with Back on the left.
 * Labels are the host's, verbatim. Back pops one frame; a segment jumps to its
 * level (0 is the parent). The host owns the stack, so these only ask: the
 * breadcrumb changes when the host publishes the new view.
 */
export const InlineProjectionBreadcrumb: React.FC<
  InlineProjectionBreadcrumbProps
> = ({ className = "" }) => {
  const frames = useUiStore((s) => s.inlineFrames);
  const depth = frames.length;
  const vscode = useVsCodeApi();

  const close = React.useCallback(
    (toDepth: number) =>
      vscode.postMessage({
        type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
        toDepth,
      }),
    [vscode]
  );

  if (depth === 0) return null;
  const parentName = inlineParentName();
  const backTarget =
    depth === 1 ? INLINE_PARENT_LABEL : frames[depth - 2].label;

  return (
    <div className={`flex items-center min-w-0 gap-1 ${className}`}>
      <button
        type="button"
        onClick={() => close(depth - 1)}
        title={`Back to ${backTarget}`}
        aria-label={`Back to ${backTarget}`}
        className="control-button flex shrink-0 items-center justify-center h-full px-1 border-0 bg-transparent text-btn-secondary-fg hover:bg-btn-secondary-hover"
      >
        <Icon name="arrow-left" className="w-4 h-4" />
      </button>
      <nav aria-label="Inline workflow breadcrumb" className="min-w-0">
        <ol className="flex items-center min-w-0 gap-1 list-none m-0 p-0 text-sm">
          <li className="flex items-center min-w-0 shrink-0">
            <button
              type="button"
              onClick={() => close(0)}
              title={parentName ?? INLINE_PARENT_LABEL}
              className="truncate bg-transparent border-0 p-0 text-link-fg hover:underline cursor-pointer"
            >
              {INLINE_PARENT_LABEL}
            </button>
          </li>
          {frames.map((frame, index) => {
            const isCurrent = index === depth - 1;
            return (
              <li key={frame.depth} className="flex items-center min-w-0 gap-1">
                <span aria-hidden="true" className="opacity-60">
                  ›
                </span>
                {isCurrent ? (
                  <span
                    aria-current="page"
                    title={frame.summary}
                    className="truncate font-semibold"
                  >
                    {frame.label}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => close(frame.depth)}
                    title={frame.summary}
                    className="truncate bg-transparent border-0 p-0 text-link-fg hover:underline cursor-pointer"
                  >
                    {frame.label}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
};
