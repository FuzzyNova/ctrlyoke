/** Merge requested built-ins with a template's authored preset catalog. */
export function effectiveTemplatePresets(
  template: Record<string, unknown>,
  field: string,
  catalog: Readonly<Record<string, Readonly<object>>>,
  label: string,
  strict = false
): unknown {
  const meta = template._templateMeta;
  const names =
    meta && typeof meta === "object" && !Array.isArray(meta)
      ? (meta as Record<string, unknown>)[field]
      : undefined;
  const authored = template[field];
  if (!Array.isArray(names)) return authored;
  const builtIns: Record<string, unknown> = {};
  for (const name of names) {
    if (
      typeof name !== "string" ||
      !Object.prototype.hasOwnProperty.call(catalog, name)
    ) {
      if (strict)
        throw new Error(`Unknown built-in ${label} preset: ${String(name)}`);
      continue;
    }
    builtIns[name] = structuredClone(catalog[name]);
  }
  if (
    authored !== undefined &&
    (authored === null ||
      typeof authored !== "object" ||
      Array.isArray(authored))
  )
    return authored;
  return { ...builtIns, ...(authored as Record<string, unknown> | undefined) };
}
