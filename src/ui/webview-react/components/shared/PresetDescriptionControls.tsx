import React from "react";
import { LocalTextInput } from "./LocalInputs";

/** A preset whose `description` the shared controls show and edit. */
interface DescribedPreset {
  description?: string;
}

const LABEL_CLASS = "text-xs font-medium text-foreground";
const INPUT_CLASS =
  "w-full px-2 py-1 text-sm bg-input-bg text-input-fg border border-input-border rounded-sm focus:outline-hidden focus:border-focus-border disabled:opacity-50";

/** The preset with `description` set, or removed when it is blank. */
export function withPresetDescription<T extends DescribedPreset>(
  preset: T,
  description: string
): T {
  const next = { ...preset };
  const trimmed = description.trim();
  if (trimmed === "") delete next.description;
  else next.description = trimmed;
  return next;
}

/** A preset row's description, beside its chips; nothing when it has none. */
export const PresetDescriptionText: React.FC<{
  preset: DescribedPreset;
  testId?: string;
}> = ({ preset, testId }) =>
  preset.description ? (
    <span className="text-xs text-description-fg" data-testid={testId}>
      {preset.description}
    </span>
  ) : null;

/** The Description field of a preset's editor. */
export const PresetDescriptionField = <T extends DescribedPreset>({
  rowId,
  preset,
  readOnly,
  onChange,
}: {
  rowId: string;
  preset: T;
  readOnly: boolean;
  onChange: (next: T) => void;
}) => (
  <div className="flex flex-col gap-1">
    <label htmlFor={`${rowId}-description`} className={LABEL_CLASS}>
      Description
    </label>
    <LocalTextInput
      id={`${rowId}-description`}
      className={INPUT_CLASS}
      value={preset.description ?? ""}
      readOnly={readOnly}
      onCommit={(next) => onChange(withPresetDescription(preset, next))}
    />
  </div>
);
