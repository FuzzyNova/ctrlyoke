import React from "react";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { INLINE_PARENT_LABEL, inlineParentName } from "@utils/inlineUndoStash";
import { BreadcrumbTrail } from "./BreadcrumbTrail";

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
  const backTarget =
    depth === 1 ? INLINE_PARENT_LABEL : frames[depth - 2].label;

  return (
    <BreadcrumbTrail
      className={className}
      navLabel="Inline workflow breadcrumb"
      rootLabel={INLINE_PARENT_LABEL}
      rootTitle={inlineParentName() ?? INLINE_PARENT_LABEL}
      onSelectRoot={() => close(0)}
      crumbs={frames.map((frame) => ({
        key: frame.depth,
        label: frame.label,
        title: frame.summary,
        onSelect: () => close(frame.depth),
      }))}
      backLabel={backTarget}
      onBack={() => close(depth - 1)}
    />
  );
};
