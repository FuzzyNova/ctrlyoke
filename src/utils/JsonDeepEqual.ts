/**
 * Structural equality for JSON-shaped values (plain objects, arrays,
 * primitives). Object key order is ignored and a key holding `undefined` is
 * the same as an absent key. Webview-safe: no Node imports.
 */
export function jsonDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((entry, index) => jsonDeepEqual(entry, b[index]))
    );
  }
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    return false;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!jsonDeepEqual(left[key], right[key])) return false;
  }
  return true;
}
