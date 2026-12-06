import type { WorktreePreset } from "@root/types/CtrlYokeTypes";
import { WORKTREE_MODES } from "@root/types/DashboardConstants";
import { ActionButton } from "./ActionButton";

export interface WorktreePresetSummaryProps {
  name: string;
  preset: WorktreePreset;
  /** Prefix for test ids. */
  idPrefix: string;
  /** Copies the preset into the Managed or Named form. */
  onCustomize: () => void;
  /** Absent hides Edit preset. */
  onEditPreset?: () => void;
  disabled?: boolean;
}

function Field({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <p className="text-xxs text-description-fg">
      {label}:{" "}
      <span className={mono ? "font-mono text-input-fg break-all" : ""}>
        {value}
      </span>
    </p>
  );
}

/**
 * Read-only view of the worktree preset a `{ use }` reference points at. The
 * reference has no override fields: Customize is the way to a tweaked copy,
 * and Edit preset goes to the catalog entry (decision 5).
 */
export function WorktreePresetSummary({
  name,
  preset,
  idPrefix,
  onCustomize,
  onEditPreset,
  disabled,
}: WorktreePresetSummaryProps) {
  const isNamed = preset.mode === WORKTREE_MODES.NAMED;
  return (
    <div
      className="space-y-2"
      data-testid={`${idPrefix}-preset-summary`}
      aria-label={`Worktree preset ${name}`}
    >
      <div className="space-y-1 rounded-sm border border-input-border bg-input-bg p-2">
        <Field label="Mode" value={isNamed ? "Named" : "Managed"} />
        {preset.mode === WORKTREE_MODES.NAMED && (
          <>
            <Field label="Branch" value={preset.branch} mono />
            {preset.directory && (
              <Field label="Directory" value={preset.directory} mono />
            )}
          </>
        )}
        <Field
          label="Base"
          value={preset.base || "Current branch (HEAD)"}
          mono
        />
        {preset.setup && <Field label="Setup" value={preset.setup} mono />}
        {preset.mode === WORKTREE_MODES.MANAGED && (
          <>
            <Field label="Merge" value={preset.merge ? "Yes" : "No"} />
            <Field label="Keep" value={preset.keep ? "Yes" : "No"} />
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <ActionButton
          label="Customize"
          icon="edit"
          onClick={onCustomize}
          disabled={disabled}
          title="Copy this preset into a custom worktree. This worktree stops following the preset."
        />
        {onEditPreset && (
          <ActionButton
            label="Edit preset"
            icon="go-to-file"
            onClick={onEditPreset}
            title="Edit this workflow preset."
          />
        )}
      </div>
      {onEditPreset && (
        <p className="text-xxs text-description-fg">
          Editing the preset applies to everything that uses it.
        </p>
      )}
    </div>
  );
}
