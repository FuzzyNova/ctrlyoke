import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** A ctrlyoke settings.json fragment, merged over what the file already holds. */
export type SettingsPatch = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function merge(
  base: Record<string, unknown>,
  patch: SettingsPatch
): Record<string, unknown> {
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const current = result[key];
    result[key] =
      isObject(current) && isObject(value) ? merge(current, value) : value;
  }
  return result;
}

/** Deep-merges `patch` into a settings JSON file, creating it if missing. */
export function mergeSettingsFile(file: string, patch: SettingsPatch): void {
  const current = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)
    : { schemaVersion: 1 };
  writeFileSync(file, `${JSON.stringify(merge(current, patch), null, 2)}\n`);
}
