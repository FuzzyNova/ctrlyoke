import React from "react";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { inheritedValueSourceLabel } from "@utils/inlineInheritedSource";

/**
 * Beside a workflow property inside an inline projection: where its value
 * comes from. An unset property shows its source ("from parent", "from
 * <ancestor>" or "from settings"); one the inline workflow sets itself shows
 * "overrides <source>" when it differs from what it would inherit, and nothing
 * when it only repeats it. Clear (the field's own control) removes the
 * override; it never writes the inherited value.
 */
export const InlineInheritedSourceNote: React.FC<{
  property: string;
  /** The inline workflow sets a value that differs from the inherited one. */
  overrides: boolean;
}> = ({ property, overrides }) => {
  const layer = useSettingsStore((s) => s.inheritedWorkflowProperties);
  const frames = useUiStore((s) => s.inlineFrames);
  const isSet = useSettingsStore(
    (s) =>
      (s.workflowProperties as Record<string, unknown>)[property] !== undefined
  );
  if (isSet && !overrides) return null;
  const source = inheritedValueSourceLabel(layer, property, frames);
  return (
    <span
      className="text-xxs text-description-fg"
      data-testid={`inherited-source-${property}`}
    >
      {isSet ? `overrides ${source.replace(/^from /, "")}` : source}
    </span>
  );
};
