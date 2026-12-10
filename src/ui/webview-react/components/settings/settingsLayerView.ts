import {
  SETTING_SCOPES,
  SETTING_SOURCE_CLI,
  type SettingWriteScope,
  type WithheldSettingState,
} from "@root/types/DashboardConstants";
import type {
  FullGlobalSettings,
  SettingSource,
  WithheldWorkspaceSetting,
} from "@root/types/WebviewMessageTypes";
import type { PartialCtrlYokeSettings } from "@root/types/CtrlYokeSettings";
import {
  cloneSettingsValue,
  getSettingDefault,
  getWorkspaceForbiddenSettingRoot,
  mergeSettingsLayers,
} from "@root/utils/SettingsLayerMerge";

/** Where a layer that does not set a key gets its value from. */
export type InheritedFrom =
  typeof SETTING_SCOPES.USER | "default" | "command-line";

export interface SettingLayerState {
  /** The active layer's own file sets this key. */
  hasOwnValue: boolean;
  /** The active layer's file has a value that Reset can remove. */
  hasLayerValue: boolean;
  ownValue: unknown;
  /** The one source the value comes from when the active layer sets nothing. */
  inheritedFrom: InheritedFrom;
  inheritedValue: unknown;
  /**
   * The other layer also sets this key. Left out when the active layer
   * inherits from that layer: its inherited label already names it.
   */
  alsoSetIn?: SettingWriteScope;
  withheldState?: WithheldSettingState;
}

function otherScope(scope: SettingWriteScope): SettingWriteScope {
  return scope === SETTING_SCOPES.USER
    ? SETTING_SCOPES.WORKSPACE
    : SETTING_SCOPES.USER;
}

function lookup(
  layer: PartialCtrlYokeSettings | undefined,
  path: string
): { found: boolean; value?: unknown } {
  let current: unknown = layer;
  for (const part of path.split(".")) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.prototype.hasOwnProperty.call(current, part)
    ) {
      return { found: false };
    }
    current = (current as Record<string, unknown>)[part];
  }
  return { found: true, value: current };
}

function setPath(
  target: Record<string, unknown>,
  path: string,
  value: unknown
): void {
  const parts = path.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const child = current[part];
    if (child === null || typeof child !== "object" || Array.isArray(child)) {
      current[part] = {};
    } else {
      current[part] = cloneSettingsValue(child);
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
}

/**
 * Same walk as `CtrlYokeConfigService.getLeafSources`: every leaf and every
 * object path along the way gets `source`.
 */
function recordSources(
  obj: unknown,
  prefix: string,
  source: SettingSource,
  sources: Record<string, SettingSource>
): void {
  if (prefix) sources[prefix] = source;
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return;
  for (const [key, value] of Object.entries(obj)) {
    recordSources(value, prefix ? `${prefix}.${key}` : key, source, sources);
  }
}

/**
 * The layers that make up `scope`'s view: the user tab shows defaults plus the
 * user file; the workspace tab adds the workspace file on top. When the
 * workspace file is the user file there is no workspace layer.
 */
function layersFor(
  full: FullGlobalSettings,
  scope: SettingWriteScope
): {
  user: PartialCtrlYokeSettings;
  workspace?: PartialCtrlYokeSettings;
} | null {
  const byScope = full.settingsByScope;
  if (!byScope) return null;
  return scope === SETTING_SCOPES.WORKSPACE &&
    full.workspaceLayerSharedWithUser !== true
    ? { user: byScope.user, workspace: byScope.workspace }
    : { user: byScope.user };
}

/**
 * Libraries that list both scopes' entries side by side (each tagged with its
 * scope). The drawer reads them from `settings`, so the scope view keeps the
 * merged value; the per-scope copies live in the `...ByScope` maps.
 */
const MERGED_COLLECTION_KEYS = [
  "conditionPresets",
  "worktreePresets",
  "stepPresets",
] as const;

/**
 * The settings as one scope tab sees them. `settings` is the defaults merged
 * with that tab's layers, so a control shows the layer's own value, else what
 * it inherits. `sources` names `scope` for a key the active layer sets and the
 * layer it inherits from otherwise (`user`, or no entry for the default), which
 * is exactly what `canResetSetting` needs: Reset is enabled whenever the active
 * layer has its own value. The preset libraries stay merged (see
 * `MERGED_COLLECTION_KEYS`). Returns `full` unchanged when the host did not send
 * `settingsByScope`.
 */
export function buildScopeSettingsView(
  full: FullGlobalSettings,
  scope: SettingWriteScope
): FullGlobalSettings {
  const layers = layersFor(full, scope);
  if (!layers) return full;
  const sources: Record<string, SettingSource> = {};
  recordSources(layers.user, "", SETTING_SCOPES.USER, sources);
  if (layers.workspace) {
    recordSources(layers.workspace, "", SETTING_SCOPES.WORKSPACE, sources);
  }
  const settings = mergeSettingsLayers(layers.user, layers.workspace);
  for (const key of MERGED_COLLECTION_KEYS) {
    (settings as unknown as Record<string, unknown>)[key] = full.settings[key];
  }
  for (const path of full.cliOverlayPaths ?? []) {
    const value = lookup(full.settings, path);
    if (!value.found) continue;
    setPath(settings as unknown as Record<string, unknown>, path, value.value);
    sources[path] = SETTING_SOURCE_CLI;
  }
  return { ...full, settings, sources };
}

/**
 * The withheld workspace value that a write at `path` could change: the value
 * at `path` itself, one it sits inside (a field of a whole-value setting such
 * as `defaults.toolPermissions.mode`), one inside the written value, or a
 * withheld preset entry or one of its fields. Mirrors the host's refusal in
 * `findWithheldWorkspaceReplacement`.
 */
export function findWithheldWorkspaceSetting(
  withheld: readonly WithheldWorkspaceSetting[],
  path: string
): WithheldWorkspaceSetting | undefined {
  const overlaps = (target: string) =>
    path === target ||
    path.startsWith(`${target}.`) ||
    target.startsWith(`${path}.`);
  return withheld.find((item) =>
    item.entryNames
      ? item.entryNames.some((name) => overlaps(`${item.settingPath}.${name}`))
      : overlaps(item.settingPath)
  );
}

/** What `scope` holds for `path`, what it inherits, and who else sets it. */
export function resolveSettingLayerState(
  full: FullGlobalSettings,
  scope: SettingWriteScope,
  path: string,
  withheldWorkspaceSettings: readonly WithheldWorkspaceSetting[] = []
): SettingLayerState {
  const byScope = full.settingsByScope;
  // A user-only setting has no workspace layer: both tabs show the user value,
  // so nothing inherits and there is no other layer to hint at.
  if (
    scope === SETTING_SCOPES.WORKSPACE &&
    getWorkspaceForbiddenSettingRoot(path)
  ) {
    return {
      ...resolveSettingLayerState(full, SETTING_SCOPES.USER, path),
      hasLayerValue: false,
      alsoSetIn: undefined,
    };
  }
  const cliValue = (full.cliOverlayPaths ?? []).includes(path)
    ? lookup(full.settings, path)
    : { found: false as const };
  const shared = full.workspaceLayerSharedWithUser === true;
  if (!byScope) {
    const hasLayerValue = full.sources[path] === scope;
    if (cliValue.found) {
      return {
        hasOwnValue: true,
        hasLayerValue,
        ownValue: cliValue.value,
        inheritedFrom: "command-line",
        inheritedValue: cliValue.value,
        alsoSetIn: undefined,
      };
    }
    return {
      hasOwnValue: hasLayerValue,
      hasLayerValue,
      ownValue: undefined,
      inheritedFrom: "default",
      inheritedValue: getSettingDefault(path),
      alsoSetIn: undefined,
    };
  }
  const own = lookup(byScope[scope], path);
  const withheldState =
    scope === SETTING_SCOPES.WORKSPACE
      ? findWithheldWorkspaceSetting(withheldWorkspaceSettings, path)?.state
      : undefined;
  const userValue = lookup(byScope.user, path);
  const inheritsFromUser =
    scope === SETTING_SCOPES.WORKSPACE && !shared && userValue.found;
  const other = otherScope(scope);
  const alsoSet =
    !shared &&
    lookup(byScope[other], path).found &&
    (own.found || !inheritsFromUser);
  if (cliValue.found) {
    return {
      hasOwnValue: true,
      hasLayerValue: own.found,
      ownValue: cliValue.value,
      inheritedFrom: "command-line",
      inheritedValue: cliValue.value,
      alsoSetIn: alsoSet ? other : undefined,
    };
  }
  return {
    hasOwnValue: own.found,
    hasLayerValue: own.found,
    ownValue: own.value,
    inheritedFrom: inheritsFromUser ? SETTING_SCOPES.USER : "default",
    inheritedValue: inheritsFromUser
      ? userValue.value
      : getSettingDefault(path),
    alsoSetIn: alsoSet ? other : undefined,
    withheldState,
  };
}

/** A value as the inherited label prints it. */
function formatInheritedValue(value: unknown): string {
  if (value === undefined || value === null) return "none";
  if (typeof value === "string") return value === "" ? "(empty)" : value;
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "number") return String(value);
  return JSON.stringify(value);
}

export interface InheritanceText {
  /** Full text: `inherits user: 14` or `default: 12`. Placeholders, tooltips. */
  text: string;
  /** Short text for the row header: `inherited from user` or `default`. */
  label: string;
}

/** The one source an inheriting layer's value comes from, never both. */
export function describeInheritance(
  state: Pick<SettingLayerState, "inheritedFrom" | "inheritedValue">
): InheritanceText {
  const value = formatInheritedValue(state.inheritedValue);
  if (state.inheritedFrom === "command-line") {
    return { text: `command line: ${value}`, label: "command line" };
  }
  return state.inheritedFrom === SETTING_SCOPES.USER
    ? { text: `inherits user: ${value}`, label: "inherited from user" }
    : { text: `default: ${value}`, label: "default" };
}
