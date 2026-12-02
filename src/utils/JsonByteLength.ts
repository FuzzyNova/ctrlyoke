/**
 * The UTF-8 byte length `JSON.stringify(value)` would have, computed by
 * walking the value instead of building the string.
 *
 * `RunHistoryCache` needs a run history's serialized size to decide whether to
 * page it and to budget the cache. Building the JSON for that alone costs a
 * string as large as the history (100 MB, or twice that when any character is
 * outside Latin-1) that a paged delivery never sends. Webview-safe and pure.
 *
 * Exact for plain JSON data (objects, arrays, strings, finite numbers,
 * booleans, null; `undefined`, functions and symbols dropped or `null`ed as
 * `JSON.stringify` does). A value with `toJSON` is measured through
 * `JSON.stringify` itself, so a `Date` or similar still agrees.
 */

const QUOTE_BYTES = 2;

/** Bytes of one string as a JSON string literal, quotes included. */
export function jsonStringByteLength(text: string): number {
  let bytes = QUOTE_BYTES;
  const length = text.length;
  for (let index = 0; index < length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0x20 && code < 0x7f) {
      // `"` and `\` are escaped with a backslash; everything else is itself.
      bytes += code === 0x22 || code === 0x5c ? 2 : 1;
    } else if (code < 0x20) {
      // \b \t \n \f \r have two-byte escapes; the rest are \u00XX.
      bytes +=
        code === 0x08 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0c ||
        code === 0x0d
          ? 2
          : 6;
    } else if (code < 0x80) {
      bytes += 1; // DEL
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdfff) {
      const next = index + 1 < length ? text.charCodeAt(index + 1) : 0;
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else {
        // A lone surrogate is written as a \udXXX escape.
        bytes += 6;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** True when `JSON.stringify` would leave this value out of an object. */
function isOmittedFromObject(value: unknown): boolean {
  return (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  );
}

export function jsonByteLength(value: unknown): number {
  if (value === null) return 4;
  switch (typeof value) {
    case "string":
      return jsonStringByteLength(value);
    case "number":
      return Number.isFinite(value) ? String(value).length : 4;
    case "boolean":
      return value ? 4 : 5;
    case "undefined":
    case "function":
    case "symbol":
      return 4; // as an array element: null
    case "bigint":
      throw new TypeError("Do not know how to serialize a BigInt");
  }
  const record = value as object;
  if (typeof (record as { toJSON?: unknown }).toJSON === "function") {
    const json = JSON.stringify(record);
    // TextEncoder rather than Buffer, so this module stays webview-safe.
    return json === undefined ? 4 : new TextEncoder().encode(json).length;
  }
  if (Array.isArray(record)) {
    let bytes = 2 + Math.max(0, record.length - 1);
    for (const item of record) bytes += jsonByteLength(item);
    return bytes;
  }
  let bytes = 2;
  let members = 0;
  for (const key of Object.keys(record)) {
    const item = (record as Record<string, unknown>)[key];
    if (isOmittedFromObject(item)) continue;
    // A member is `"key":value`, comma-separated.
    bytes += jsonStringByteLength(key) + 1 + jsonByteLength(item);
    members++;
  }
  return bytes + Math.max(0, members - 1);
}
