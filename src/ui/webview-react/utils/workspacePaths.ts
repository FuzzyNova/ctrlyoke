/** Spell every path separator `/`, the one form UI-facing paths use. */
export function toForwardSlashPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

/**
 * True for a viewer path that is not workspace-relative: an absolute path, or
 * one that climbs out with `..`. The server decides whether it can be opened.
 * Pass a path already relativized with `toWorkspaceRelative`.
 */
export function isOutsideWorkspaceViewerPath(filePath: string): boolean {
  return /^([/\\]|[A-Za-z]:|\.\.([/\\]|$))/.test(filePath);
}

/**
 * The absolute path of a viewer path, spelled with the workspace root's own
 * separator so it can be pasted into a shell on that computer. Not for a
 * multi-root workspace, whose viewer paths start with a folder name.
 */
export function toAbsoluteWorkspacePath(
  viewerPath: string,
  workspaceRoot: string
): string {
  if (isOutsideWorkspaceViewerPath(viewerPath)) return viewerPath;
  const separator = workspaceRoot.includes("\\") ? "\\" : "/";
  const root = workspaceRoot.replace(/[/\\]$/, "");
  return [root, ...viewerPath.split(/[/\\]/).filter(Boolean)].join(separator);
}

/**
 * Strip a workspace root prefix from an absolute path, returning a
 * workspace-relative path. Returns the original string unchanged when the
 * path is already relative or when workspaceRoot is not set. A path equal to
 * the workspace root itself (e.g. a directory picker's default location)
 * maps to `""`, the viewer-path spelling of the root.
 * Handles mixed forward-/back-slash separators (Windows paths sent over HTTP).
 * Ignores case on Windows, where VS Code's uri.fsPath may return "c:\..." while
 * AI output uses "C:/...". Elsewhere two spellings can be two folders, so a path
 * in another case stays absolute and the server decides whose it is.
 */
export function toWorkspaceRelative(
  filePath: string,
  workspaceRoot: string | null | undefined
): string {
  if (!workspaceRoot || !filePath) return toForwardSlashPath(filePath);
  const norm = toForwardSlashPath(filePath);
  const root = toForwardSlashPath(workspaceRoot).replace(/\/$/, "");
  const isWindows = /^(?:[A-Za-z]:|\/\/)/.test(root);
  const fold = (value: string) => (isWindows ? value.toLowerCase() : value);
  if (fold(norm) === fold(root)) return "";
  if (fold(norm).startsWith(fold(root) + "/")) {
    return norm.slice(root.length + 1);
  }
  // Always return forward-slash normalized path so that selectedFilePath is
  // consistent regardless of whether filePath was absolute or already relative.
  return norm;
}
