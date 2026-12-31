import { isRecord as isPlainObject } from "../utils/JsonTypeGuards";
import type {
  CtrlYokeGlobalSettings,
  PartialCtrlYokeSettings,
} from "../types/CtrlYokeSettings";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../types/CtrlYokeSettings";
import settingsSchema from "../../schemas/settings-schema.json";
import workflowSchema from "../../schemas/workflow-schema.json";
import { SETTING_PATHS } from "../types/DashboardConstants";

/**
 * Node-free settings merge shared by `CtrlYokeConfigService` (the host) and
 * the settings drawer (the webview), so the drawer's per-scope view is built
 * by the same rules as the effective settings and cannot drift from them.
 */

export type JsonSchema = {
  [key: string]: unknown;
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
};

const SCHEMA_DOCUMENTS: Record<string, JsonSchema> = {
  "settings.json": settingsSchema as JsonSchema,
  "workflow.json": workflowSchema as JsonSchema,
};

function resolveSchemaRef(schema: JsonSchema): JsonSchema {
  if (!schema.$ref) return schema;
  const [document = "settings.json", pointer = ""] = schema.$ref.split("#");
  const root = SCHEMA_DOCUMENTS[document.split("/").pop() ?? document];
  if (!root || !pointer) return schema;
  return (
    pointer
      .split("/")
      .filter(Boolean)
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce<JsonSchema | undefined>((current, part) => {
        const referenced = current?.[part];
        return referenced && typeof referenced === "object"
          ? (referenced as JsonSchema)
          : undefined;
      }, root) ?? schema
  );
}

export function schemaAllowsNull(
  schema: JsonSchema,
  seen = new Set<JsonSchema>()
): boolean {
  if (seen.has(schema)) return false;
  seen.add(schema);
  if (
    schema.type === "null" ||
    (Array.isArray(schema.type) && schema.type.includes("null"))
  ) {
    return true;
  }
  if (schema.$ref) return schemaAllowsNull(resolveSchemaRef(schema), seen);
  return [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].some((branch) =>
    schemaAllowsNull(branch, seen)
  );
}

/**
 * Derive nullable setting leaves from the same schemas used to validate files,
 * so merge exceptions cannot drift from settings-schema.json.
 */
export function getSettingSchema(settingPath: string): JsonSchema | undefined {
  let current: JsonSchema | undefined = SCHEMA_DOCUMENTS["settings.json"];
  for (const part of settingPath.split(".")) {
    if (!current) return undefined;
    current = resolveSchemaRef(current).properties?.[part];
  }
  return current;
}

export function cloneSettingsValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneSettingsValue(item)) as T;
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        cloneSettingsValue(item),
      ])
    ) as T;
  }
  return value;
}

/**
 * Settings that only the user layer may hold: machine-scoped or user-only, so
 * a workspace file never carries them (the config service drops them on read
 * and rejects writes). The settings drawer shows them as user values on both
 * scope tabs.
 */
export const WORKSPACE_FORBIDDEN_SETTING_ROOTS = [
  SETTING_PATHS.WORKTREES,
  SETTING_PATHS.STORAGE,
  SETTING_PATHS.UPDATES,
  SETTING_PATHS.STATUS_LINE,
  SETTING_PATHS.USAGE_TRACKING_ENABLED,
  SETTING_PATHS.LANGUAGE_SERVERS_IDLE_SHUTDOWN_MINUTES,
  SETTING_PATHS.LANGUAGE_SERVERS_MAX_RUNNING,
  SETTING_PATHS.LANGUAGE_SERVERS_START_ON_LAUNCH,
] as const;

export function getWorkspaceForbiddenSettingRoot(
  settingPath: string
): (typeof WORKSPACE_FORBIDDEN_SETTING_ROOTS)[number] | undefined {
  return WORKSPACE_FORBIDDEN_SETTING_ROOTS.find(
    (root) => settingPath === root || settingPath.startsWith(`${root}.`)
  );
}

export function getSettingDefault(settingPath: string): unknown {
  return settingPath.split(".").reduce<unknown>((current, part) => {
    if (!isPlainObject(current)) return undefined;
    return current[part];
  }, CTRLYOKE_SETTINGS_DEFAULTS);
}

/** Recursively merge compatible objects, keeping defaults for malformed sections. */
export function deepMerge<T extends Record<string, unknown>>(
  target: T,
  source: Partial<T>,
  prefix = ""
): T {
  const result = { ...target };
  for (const key of Object.keys(source) as (keyof T)[]) {
    const sourceVal = source[key];
    const targetVal = result[key];
    const settingPath = prefix ? `${prefix}.${String(key)}` : String(key);
    const settingDefault = getSettingDefault(settingPath);
    // modelPricing has freeform harness and model keys, so the schema's
    // object defaults cannot describe its nested merge boundaries. Merge its
    // harness tables per model; a workspace model object still replaces the
    // corresponding user model object as one rate entry.
    const isModelPricingHarness =
      settingPath.startsWith(`${SETTING_PATHS.MODEL_PRICING}.`) &&
      settingPath.split(".").length === 2;
    const isObjectSection =
      isPlainObject(settingDefault) || isModelPricingHarness;
    if (
      isObjectSection &&
      !isPlainObject(sourceVal) &&
      !(
        sourceVal === null &&
        schemaAllowsNull(getSettingSchema(settingPath) ?? {})
      )
    ) {
      continue;
    }
    if (
      isObjectSection &&
      isPlainObject(sourceVal) &&
      isPlainObject(targetVal)
    ) {
      result[key] = deepMerge(
        targetVal as Record<string, unknown>,
        sourceVal as Record<string, unknown>,
        settingPath
      ) as T[keyof T];
    } else if (
      isPlainObject(sourceVal) &&
      targetVal === null &&
      schemaAllowsNull(getSettingSchema(settingPath) ?? {}) &&
      isObjectSection
    ) {
      result[key] = deepMerge(
        settingDefault as Record<string, unknown>,
        sourceVal,
        settingPath
      ) as T[keyof T];
    } else if (sourceVal !== undefined) {
      result[key] = sourceVal as T[keyof T];
    }
  }
  return result;
}

/**
 * `spelling.words` is the one array setting whose scopes add up instead of
 * replacing each other: a team commits project terms to the workspace file
 * while each user keeps a personal list. The user value (or the default when
 * the user never set one) is the base, so removing a default word from the
 * user list sticks.
 */
export function withUnionedSpellingWords(
  merged: CtrlYokeGlobalSettings,
  userLayerWords: readonly string[],
  workspaceWords: readonly (string | undefined)[] | undefined
): CtrlYokeGlobalSettings {
  if (!Array.isArray(workspaceWords) || !Array.isArray(userLayerWords)) {
    return merged;
  }
  const words = [
    ...new Set(
      [...userLayerWords, ...workspaceWords].filter(
        (word): word is string => typeof word === "string"
      )
    ),
  ];
  return { ...merged, spelling: { ...merged.spelling, words } };
}

/**
 * Defaults, then the user layer, then (when given) the workspace layer, with
 * `spelling.words` unioned across the two layers. The CLI overlay is not part
 * of this: it is a host-only layer.
 */
export function mergeSettingsLayers(
  userLayer: PartialCtrlYokeSettings | undefined,
  workspaceLayer?: PartialCtrlYokeSettings
): CtrlYokeGlobalSettings {
  let result = cloneSettingsValue(
    CTRLYOKE_SETTINGS_DEFAULTS
  ) as CtrlYokeGlobalSettings;
  if (userLayer) {
    result = deepMerge(
      result as unknown as Record<string, unknown>,
      userLayer as unknown as Record<string, unknown>
    ) as unknown as CtrlYokeGlobalSettings;
  }
  if (workspaceLayer) {
    const userLayerSpellingWords = result.spelling.words;
    result = deepMerge(
      result as unknown as Record<string, unknown>,
      workspaceLayer as unknown as Record<string, unknown>
    ) as unknown as CtrlYokeGlobalSettings;
    result = withUnionedSpellingWords(
      result,
      userLayerSpellingWords,
      workspaceLayer.spelling?.words
    );
  }
  return cloneSettingsValue(result);
}
