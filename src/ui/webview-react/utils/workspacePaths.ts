/**
 * Strip a workspace root prefix from an absolute path. Already-relative paths
 * and paths outside the root stay unchanged apart from slash normalization.
 * Windows comparisons ignore case because VS Code can vary drive-letter case.
 */
export function toWorkspaceRelative(
  filePath: string,
  workspaceRoot: string | null | undefined
): string {
  if (!workspaceRoot || !filePath) return filePath.replace(/\\/g, "/");
  const norm = filePath.replace(/\\/g, "/");
  const root = workspaceRoot.replace(/\\/g, "/").replace(/\/$/, "");
  const isWindows = /^(?:[A-Za-z]:|\/\/)/.test(root);
  const fold = (value: string) => (isWindows ? value.toLowerCase() : value);
  if (fold(norm) === fold(root)) return "";
  if (fold(norm).startsWith(fold(root) + "/")) {
    return norm.slice(root.length + 1);
  }
  return norm;
}
