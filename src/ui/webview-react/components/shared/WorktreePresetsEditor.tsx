import React, { type ReactNode } from "react";
import type {
  WorktreeConfig,
  WorktreePreset,
  WorktreePresets,
} from "@root/types/CtrlYokeTypes";
import { getReservedWorktreePresetNames } from "@root/types/BuiltInWorktreePresets";
import { WORKTREE_MODES } from "@root/types/DashboardConstants";
import { worktreePresetWarnings } from "@root/types/WorktreePresetWarnings";
import {
  dropdownWarningClass,
  dropdownWarningIcon,
} from "@utils/dropdownValidation";
import { Icon } from "./Icon";
import { PresetCatalogEditor } from "./PresetCatalogEditor";
import {
  HiddenFromAgentsChip,
  PresetMcpCheckbox,
  unusedHiddenPresetWarning,
} from "./PresetMcpControls";
import { WorktreeConfigEditor } from "./WorktreeConfigEditor";

export interface WorktreePresetsEditorProps {
  presets: WorktreePresets;
  onChange: (next: WorktreePresets) => void;
  useCounts?: Readonly<Record<string, number>>;
  /** Warn on an editable row agents can't use and nothing refers to; needs `useCounts`. */
  warnUnusedHidden?: boolean;
  readOnly?: boolean | readonly string[];
  deletableNames?: readonly string[];
  renderLeading?: (name: string, preset: WorktreePreset) => ReactNode;
  renderDetails?: (name: string, preset: WorktreePreset) => ReactNode;
  idPrefix?: string;
  worktree?: WorktreeConfig;
  narrow?: boolean;
  expandedName?: string;
}

const OPTIONS = [
  { value: WORKTREE_MODES.MANAGED, label: "Managed" },
  { value: WORKTREE_MODES.NAMED, label: "Named" },
];
const CHIP =
  "rounded-sm border border-border px-1 text-xxs text-description-fg";

export const WorktreePresetsEditor: React.FC<WorktreePresetsEditorProps> = ({
  presets,
  onChange,
  useCounts,
  warnUnusedHidden,
  worktree,
  narrow = true,
  expandedName,
  readOnly,
  deletableNames,
  renderLeading,
  renderDetails,
  idPrefix = "worktree-presets",
}) => {
  // Conflicts are checked on the workflow's own presets; a read-only row is a
  // preview of a library or built-in entry that the workflow doesn't hold.
  const previews = readOnly === true ? Object.keys(presets) : readOnly || [];
  const warnings = worktreePresetWarnings(
    Object.fromEntries(
      Object.entries(presets).filter(([name]) => !previews.includes(name))
    ),
    worktree
  );
  return (
    <PresetCatalogEditor<WorktreePreset>
      value={presets}
      onChange={onChange}
      useCounts={useCounts}
      rowWarning={
        warnUnusedHidden
          ? (name, preset) =>
              unusedHiddenPresetWarning(preset, useCounts?.[name] ?? 0)
          : undefined
      }
      narrow={narrow}
      expandedName={expandedName}
      idPrefix={idPrefix}
      readOnly={readOnly}
      deletableNames={deletableNames}
      renderLeading={renderLeading}
      renderDetails={renderDetails}
      reservedNames={getReservedWorktreePresetNames()}
      createPreset={() => ({ mode: WORKTREE_MODES.MANAGED })}
      renameLockedTitle={(uses) =>
        `Used by ${uses} ${uses === 1 ? "reference" : "references"}; change those references before renaming`
      }
      emptyText="Orchestrator agents can queue a step in its own worktree only from a preset listed here."
      emptyEditorText="Add a preset to edit it here."
      renderSummary={(_name, preset) => (
        <>
          <span className={CHIP}>
            {preset.mode === WORKTREE_MODES.MANAGED ? "Managed" : "Named"}
          </span>
          {preset.mode === WORKTREE_MODES.MANAGED && preset.merge && (
            <span className={CHIP}>Merges</span>
          )}
          {preset.mode === WORKTREE_MODES.NAMED && (
            <span className="text-xs font-mono">{preset.branch}</span>
          )}
          <HiddenFromAgentsChip preset={preset} />
        </>
      )}
      renderPreview={(name, preset) => (
        <>
          {preset.mode === WORKTREE_MODES.NAMED && (
            <span className="text-xs text-description-fg">
              Everything that uses this preset shares one worktree, even across
              workflows. Only one can run there at a time, each picks up where
              the last left off, and ctrlyoke never merges the branch. To run
              work in parallel, use a Managed preset.
            </span>
          )}
          {preset.setup && (
            <span
              className="block w-full truncate font-mono text-xs text-description-fg"
              title={preset.setup}
            >
              {preset.setup}
            </span>
          )}
          {warnings[name]?.map((warning) => (
            <span
              key={warning}
              className={`text-xs ${dropdownWarningClass(warning)}`}
            >
              <Icon name={dropdownWarningIcon()} /> {warning}
            </span>
          ))}
        </>
      )}
      renderEditor={(name, preset, readOnly, update, rowId) => (
        <>
          <PresetMcpCheckbox
            name={name}
            preset={preset}
            readOnly={readOnly}
            onChange={update}
          />
          <WorktreeConfigEditor
            idPrefix={rowId}
            label="Worktree mode"
            value={preset}
            options={OPTIONS}
            seedDefaults={undefined}
            narrow={narrow}
            disabled={readOnly}
            onChange={(next) => {
              if (next && typeof next === "object" && "mode" in next)
                update(next);
            }}
          />
        </>
      )}
    />
  );
};
