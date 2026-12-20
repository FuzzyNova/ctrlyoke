import React from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";

/** The one field these controls read and write, on every preset kind. */
export interface McpFlagged {
  mcp?: boolean;
}

/** Shown on a row the workflow defines when nothing can use it. */
export const UNUSED_HIDDEN_PRESET_MESSAGE =
  "Nothing uses this preset: no step refers to it and agents can't use it";

const CHIP =
  "rounded-sm border border-border px-1 text-xxs text-description-fg";

/** `preset` with `mcp: false` set, or the key removed when agents may use it. */
export function withMcp<T extends McpFlagged>(
  preset: T,
  available: boolean
): T {
  const next = { ...preset };
  if (available) delete next.mcp;
  else next.mcp = false;
  return next;
}

/**
 * The warning for a preset the workflow defines that nothing can use: agents
 * can't (`mcp: false`) and no step refers to it (decision 10 of
 * UNIFIED_PRESET_LIBRARY_PLAN.md).
 */
export function unusedHiddenPresetWarning(
  preset: McpFlagged,
  uses: number
): string | undefined {
  return preset.mcp === false && uses === 0
    ? UNUSED_HIDDEN_PRESET_MESSAGE
    : undefined;
}

/** The names of rows in `presets` that have the warning, in map order. */
export function unusedHiddenPresetNames(
  presets: Readonly<Record<string, McpFlagged>>,
  useCounts?: Readonly<Record<string, number>>
): string[] {
  return Object.entries(presets)
    .filter(
      ([name, preset]) =>
        unusedHiddenPresetWarning(preset, useCounts?.[name] ?? 0) !== undefined
    )
    .map(([name]) => name);
}

/** The collapsed row's marker for a preset agents can't use. */
export const HiddenFromAgentsChip: React.FC<{ preset: McpFlagged }> = ({
  preset,
}) =>
  preset.mcp === false ? (
    <span className={CHIP}>Hidden from agents</span>
  ) : null;

/**
 * **Available to agents (MCP)** under a preset's title row. Unchecking writes
 * `mcp: false`; checking removes the key. A read-only row (a preview of a
 * built-in or library entry) shows the flag it would be copied with.
 */
export function PresetMcpCheckbox<T extends McpFlagged>({
  name,
  preset,
  readOnly,
  onChange,
}: {
  name: string;
  preset: T;
  readOnly: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs">
      <input
        type="checkbox"
        aria-label={`Available to agents (MCP) for ${name}`}
        checked={preset.mcp !== false}
        disabled={readOnly}
        onChange={(event) => onChange(withMcp(preset, event.target.checked))}
        className="w-4 h-4 accent-focus-border"
      />
      Available to agents (MCP)
    </label>
  );
}

/** "1 warning" or "N warnings". */
function unusedPresetsWarningLabel(count: number): string {
  return `${count} ${count === 1 ? "warning" : "warnings"}`;
}

/**
 * The warning icon on a collapsed presets section's title. It names the count
 * for assistive tech and in its tooltip. Renders nothing without any.
 */
export const UnusedPresetsMarker: React.FC<{ count: number }> = ({ count }) =>
  count === 0 ? null : (
    <Icon
      name="warning"
      className="shrink-0 text-xs text-warning-fg"
      title={`${unusedPresetsWarningLabel(count)}: ${UNUSED_HIDDEN_PRESET_MESSAGE}`}
      aria-label={unusedPresetsWarningLabel(count)}
    />
  );

/**
 * An expanded presets section's warning count and **Remove unused**, on their
 * own row under the title, which removes exactly the rows counted (`names`).
 * Renders nothing without any.
 */
export const UnusedPresetsActions: React.FC<{
  names: readonly string[];
  onRemove: (names: readonly string[]) => void;
}> = ({ names, onRemove }) =>
  names.length === 0 ? null : (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className="text-xs text-warning-fg"
        data-testid="unused-presets-warning-count"
        title={UNUSED_HIDDEN_PRESET_MESSAGE}
      >
        <Icon name="warning" /> {unusedPresetsWarningLabel(names.length)}
      </span>
      <Button
        size="sm"
        variant="secondary"
        title="Remove the presets with a warning"
        onClick={() => onRemove(names)}
      >
        Remove unused
      </Button>
    </div>
  );

/** `map` without `names`. */
export function withoutPresets<T>(
  map: Readonly<Record<string, T>> | undefined,
  names: readonly string[]
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(map ?? {}).filter(([name]) => !names.includes(name))
  );
}
