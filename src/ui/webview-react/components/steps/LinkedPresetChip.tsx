import React from "react";
import { Icon } from "../shared/Icon";
import type { LinkedPresetInfo } from "@hooks/useLinkedPreset";

/**
 * The link chip on a step row: the step preset a linked step stands for.
 * Clicking it opens the preset in the editor. An unresolved reference shows
 * the chip in a warning style, with nothing to open.
 */
export function LinkedPresetChip({
  link,
  className = "",
}: {
  link: LinkedPresetInfo;
  className?: string;
}): React.ReactElement {
  const tone = link.unresolved
    ? "bg-warning-bg text-warning-fg"
    : "bg-badge-bg text-badge-fg";
  const content = (
    <>
      <Icon name="link" className="text-xxs" />
      <span className="min-w-0 truncate">{link.name}</span>
    </>
  );
  const base = `inline-flex min-w-0 max-w-[10rem] shrink items-center gap-0.5 px-1 py-px rounded-sm text-xxs ${tone} ${className}`;
  if (!link.canEdit) {
    return (
      <span
        className={base}
        data-testid="linked-preset-chip"
        title={
          link.unresolved
            ? `Step preset '${link.name}' is not defined in this workflow`
            : `From step preset '${link.name}'`
        }
      >
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`${base} hover:underline`}
      data-testid="linked-preset-chip"
      title={`Linked to step preset '${link.name}'. Click to edit the preset.`}
      aria-label={`Edit preset ${link.name}`}
      onClick={(event) => {
        event.stopPropagation();
        link.editPreset();
      }}
    >
      {content}
    </button>
  );
}
