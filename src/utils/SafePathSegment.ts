// Windows reserved device names (case-insensitive), rejected as any path segment.
const WINDOWS_RESERVED_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

/** Reduce an untrusted cross-platform filename to one portable path segment. */
export function sanitizeFileName(name: string, maxBytes = 255): string {
  const lastSegment = name.split(/[\\/]/).pop() ?? "";
  let safe = lastSegment
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .replace(/[. ]+$/g, "");
  if (!safe || safe === "." || safe === "..") safe = "file";

  // Windows reserves a device name whatever follows its first dot.
  const deviceName = safe.split(".")[0].trimEnd().toLowerCase();
  if (WINDOWS_RESERVED_NAMES.has(deviceName)) safe = `_${safe}`;

  const dot = safe.lastIndexOf(".");
  let stem = dot > 0 ? safe.slice(0, dot) : safe;
  let extension = dot > 0 ? safe.slice(dot) : "";

  const fit = (value: string, bytes: number): string => {
    let result = "";
    for (const character of value) {
      if (Buffer.byteLength(result + character, "utf8") > bytes) break;
      result += character;
    }
    return result;
  };
  if (Buffer.byteLength(stem + extension, "utf8") > maxBytes) {
    if (Buffer.byteLength(extension, "utf8") >= maxBytes) {
      extension = fit(extension, maxBytes - 1);
      stem = "";
    } else {
      stem = fit(stem, maxBytes - Buffer.byteLength(extension, "utf8"));
    }
  }
  // Shortening can leave a new trailing dot or space.
  return `${stem}${extension}`.replace(/[. ]+$/, "") || "file";
}

export function isSafeSegment(segment: string): boolean {
  if (!segment || segment === "." || segment === "..") {
    return false;
  }
  if (segment.includes("/") || segment.includes("\\")) {
    return false;
  }
  const withoutExtensions = segment.split(".")[0];
  if (WINDOWS_RESERVED_NAMES.has(withoutExtensions.toLowerCase())) {
    return false;
  }
  return true;
}
