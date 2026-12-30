/** Splits a path's trailing `:line`, preserving Windows drive-letter colons. */
export function parseFilePathAndLine(raw: string): {
  path: string;
  line?: number;
} {
  const colon = raw.lastIndexOf(":");
  if (colon > 1) {
    const suffix = raw.slice(colon + 1);
    if (/^\d+$/.test(suffix)) {
      return { path: raw.slice(0, colon), line: parseInt(suffix, 10) };
    }
  }
  return { path: raw };
}
