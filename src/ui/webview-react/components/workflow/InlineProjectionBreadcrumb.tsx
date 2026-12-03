import React from "react";
import { INLINE_PROJECTION_UI_TEXT } from "@root/types/DashboardConstants";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";
import { formatFinalPassLabel } from "@root/utils/FinalStepLabels";
import { useUiStore } from "@store/uiStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { inlineRootLabel } from "@utils/inlineUndoStash";
import {
  frameSelectionAddress,
  openInlineAddress,
} from "@utils/inlineAddressNavigation";
import {
  BreadcrumbTrail,
  type BreadcrumbCrumb,
  type BreadcrumbCrumbMenu,
} from "./BreadcrumbTrail";

interface InlineProjectionBreadcrumbProps {
  className?: string;
}

/** A frame's crumb text: the host's label, a finalStep's pass, and ` #<attempt>` once the step has more than one. */
export function frameCrumbLabel(frame: InlineProjectionViewFrame): string {
  const pass = frame.selection?.pass;
  const base =
    pass !== undefined
      ? `${frame.label} (${formatFinalPassLabel(pass)})`
      : frame.label;
  const attempt = frame.selection?.attempt;
  return attempt !== undefined && (frame.attempts?.length ?? 0) > 1
    ? `${base} #${attempt}`
    : base;
}

/**
 * The picker a crumb offers when its level has more than one choice: passes
 * for a finalStep, otherwise attempts. Picking one reopens that level with the
 * selection changed and the deeper levels cut off.
 */
function frameMenu(
  frame: InlineProjectionViewFrame,
  open: (
    frame: InlineProjectionViewFrame,
    pass?: number,
    attempt?: number
  ) => void
): BreadcrumbCrumbMenu | undefined {
  const passes = frame.passes ?? [];
  if (passes.length > 1) {
    return {
      label: INLINE_PROJECTION_UI_TEXT.BREADCRUMB_PICKER_LABEL,
      items: passes.map((pass) => ({
        key: `pass-${pass}`,
        label: formatFinalPassLabel(pass),
        current: pass === frame.selection?.pass,
        onSelect: () => open(frame, pass),
      })),
    };
  }
  const attempts = frame.attempts ?? [];
  if (attempts.length > 1) {
    return {
      label: INLINE_PROJECTION_UI_TEXT.BREADCRUMB_PICKER_LABEL,
      items: attempts.map((attempt) => ({
        key: `attempt-${attempt}`,
        label: `${INLINE_PROJECTION_UI_TEXT.BREADCRUMB_ATTEMPT_ITEM} ${attempt}`,
        current: attempt === frame.selection?.attempt,
        onSelect: () => open(frame, frame.selection?.pass, attempt),
      })),
    };
  }
  return undefined;
}

/**
 * The only breadcrumb for drafts, runs and child runs (design §3): `<root
 * label> › <frame label> › …` in place of the workflow switcher, with Back on
 * the left. Labels are the host's, verbatim (the root's is `<workflow name> —
 * Run <runId>` for a run base). Back pops one frame; a segment jumps to its
 * level (0 is the parent). The host owns the stack, so these only ask: the
 * breadcrumb changes when the host publishes the new view.
 */
export const InlineProjectionBreadcrumb: React.FC<
  InlineProjectionBreadcrumbProps
> = ({ className = "" }) => {
  const frames = useUiStore((s) => s.inlineFrames);
  const baseLabel = useUiStore((s) => s.inlineBaseLabel);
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

  const openSelection = React.useCallback(
    (frame: InlineProjectionViewFrame, pass?: number, attempt?: number) => {
      const address = frameSelectionAddress(frame, {
        ...(pass !== undefined ? { pass } : {}),
        ...(attempt !== undefined ? { attempt } : {}),
      });
      if (address) openInlineAddress(vscode, address);
    },
    [vscode]
  );

  if (depth === 0) return null;
  const rootLabel = baseLabel ?? inlineRootLabel();
  const backTarget =
    depth === 1 ? rootLabel : frameCrumbLabel(frames[depth - 2]);

  const crumbs: BreadcrumbCrumb[] = frames.map((frame) => {
    const menu = frameMenu(frame, openSelection);
    return {
      key: frame.depth,
      label: frameCrumbLabel(frame),
      title: frame.summary,
      onSelect: () => close(frame.depth),
      ...(menu ? { menu } : {}),
    };
  });

  return (
    <BreadcrumbTrail
      className={className}
      navLabel={INLINE_PROJECTION_UI_TEXT.BREADCRUMB_NAV_LABEL}
      rootLabel={rootLabel}
      rootTitle={rootLabel}
      onSelectRoot={() => close(0)}
      crumbs={crumbs}
      backLabel={backTarget}
      onBack={() => close(depth - 1)}
    />
  );
};
