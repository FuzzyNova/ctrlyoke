import { INLINE_PROJECTION_UI_TEXT } from "@root/types/DashboardConstants";
import type {
  InlineInheritableKey,
  InlineProjectionInheritedLayer,
  InlineProjectionViewFrame,
} from "@root/types/WebviewMessageTypes";
import { INLINE_PARENT_LABEL, inlineParentName } from "./inlineUndoStash";

/**
 * Where an inline workflow's value for `key` comes from when it does not set
 * one itself (design §3): the immediate parent ("from parent"), a further
 * ancestor ("from <its breadcrumb label>"), or, when no ancestor supplies it,
 * settings ("from settings"). The layer's `fromDepth` counts levels from the
 * top-level workflow (0); the innermost frame's immediate parent is level
 * `frames.length - 1`.
 */
export function inheritedValueSourceLabel(
  layer: InlineProjectionInheritedLayer | null,
  key: string,
  frames: readonly Pick<InlineProjectionViewFrame, "label">[]
): string {
  const entry = layer?.[key as InlineInheritableKey];
  if (!entry) return INLINE_PROJECTION_UI_TEXT.INHERITED_FROM_SETTINGS;
  if (entry.fromDepth >= frames.length - 1) {
    return INLINE_PROJECTION_UI_TEXT.INHERITED_FROM_PARENT;
  }
  const ancestor =
    entry.fromDepth <= 0
      ? (inlineParentName() ?? INLINE_PARENT_LABEL)
      : (frames[entry.fromDepth - 1]?.label ?? INLINE_PARENT_LABEL);
  return `from ${ancestor}`;
}
