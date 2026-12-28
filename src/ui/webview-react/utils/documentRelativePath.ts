import { toForwardSlashPath } from "@components/shared/fileBrowserShared";

/** The part of a path that `..` can never climb above. */
const PATH_ROOT_PATTERN = /^(?:\/\/[^/]+\/[^/]+\/|[A-Za-z]:\/|\/)/;

/**
 * Resolve a path written inside a document against that document's folder, as
 * Markdown links are. An absolute path is returned unchanged. A workspace-
 * relative document can yield a path that still starts with `..`: it points
 * outside the workspace, and the opener decides what to do with it.
 */
export function resolveDocumentRelativePath(
  path: string,
  documentPath: string
): string {
  const target = toForwardSlashPath(path);
  if (PATH_ROOT_PATTERN.test(target)) return path;

  const document = toForwardSlashPath(documentPath);
  const root = PATH_ROOT_PATTERN.exec(document)?.[0] ?? "";
  const folder = document.slice(root.length).split("/").slice(0, -1);
  const resolved: string[] = [];
  for (const segment of [...folder, ...target.split("/")]) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") {
      resolved.push(segment);
    } else if (resolved.length > 0 && resolved[resolved.length - 1] !== "..") {
      resolved.pop();
    } else if (!root) {
      resolved.push(segment);
    }
  }
  return root + resolved.join("/");
}
