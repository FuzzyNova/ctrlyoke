import React from "react";
import { AnimatedSection } from "./AnimatedSection";
import { Icon } from "./Icon";
import { PropertyGroup } from "./PropertyGroup";
import { UnusedPresetsActions, UnusedPresetsMarker } from "./PresetMcpControls";

/**
 * One collapsible presets block in the workflow properties panel (condition,
 * worktree, and step presets). The title row holds only the toggle and the
 * library button, so a narrow panel never squeezes the title away. When
 * presets have a warning, a collapsed section shows a warning icon after the
 * title. An expanded one shows the count and **Remove unused** on their own
 * row under it.
 */
export const PresetsSection: React.FC<{
  /** The toggle's element id, a focus and reveal target. */
  id: string;
  /** The title, e.g. "Worktree presets (2)". */
  title: string;
  expanded: boolean;
  onToggle: () => void;
  /** The names of rows with the unused-hidden warning. */
  unusedNames: readonly string[];
  /** Removes `names`; omit it to show neither the warning nor the button. */
  onRemoveUnused?: (names: readonly string[]) => void;
  /** The button that opens the matching preset library. */
  libraryButton: React.ReactNode;
  children: React.ReactNode;
}> = ({
  id,
  title,
  expanded,
  onToggle,
  unusedNames,
  onRemoveUnused,
  libraryButton,
  children,
}) => {
  const warned = onRemoveUnused ? unusedNames : [];
  return (
    <PropertyGroup>
      <div className="flex items-center justify-between gap-2">
        <button
          id={id}
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex min-w-0 items-center gap-1 text-left text-xs font-semibold uppercase text-description-fg transition-colors hover:text-foreground"
        >
          <Icon
            name="chevron-right"
            className={`shrink-0 text-xs transition-transform duration-150 ${
              expanded ? "rotate-90" : ""
            }`}
          />
          <span className="truncate">{title}</span>
          {!expanded && <UnusedPresetsMarker count={warned.length} />}
        </button>
        {libraryButton}
      </div>
      <AnimatedSection visible={expanded}>
        <div className="space-y-2">
          {onRemoveUnused && (
            <UnusedPresetsActions names={warned} onRemove={onRemoveUnused} />
          )}
          {children}
        </div>
      </AnimatedSection>
    </PropertyGroup>
  );
};
