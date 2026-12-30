/**
 * The background and dimming of a step row, shared by the row and whatever is
 * drawn under it, so the two read as one row.
 */
export function getStepRowSurfaceClasses({
  isSelected,
  isCurrent,
  isDisabled,
  dimmed,
}: {
  isSelected: boolean;
  isCurrent: boolean;
  isDisabled: boolean;
  dimmed: boolean;
}): string[] {
  const background = isSelected
    ? "bg-list-active-bg text-list-active-fg"
    : isCurrent
      ? "bg-list-inactive-bg"
      : "hover:bg-list-hover-bg";
  return [
    background,
    dimmed ? "opacity-80" : "",
    isDisabled ? "opacity-85" : "",
  ];
}
