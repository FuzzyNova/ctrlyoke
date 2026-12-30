export const STEP_OUTPUT_TOOLTIP = "Click to show its output";

export function getStepPrimaryAction(
  allowSelection: boolean,
  hasContextMenu: boolean
): string {
  if (!allowSelection) return STEP_OUTPUT_TOOLTIP;
  return hasContextMenu
    ? "Click to edit — right-click for options"
    : "Click to edit";
}

export function getChipPrimaryAction(
  label: string,
  allowSelection: boolean
): string {
  return allowSelection
    ? `${label} — click to edit, right-click for options`
    : `${label} — ${STEP_OUTPUT_TOOLTIP}`;
}
