import * as fs from "fs";
import * as path from "path";
import {
  EXTERNAL_FILE_ACCESS_KINDS,
  type ExternalFileAccessKind,
} from "../types/DashboardConstants";
import { isPathWithinAnyDirectory, realpathOrSelf } from "./PathSecurity";

/** Files the user chose to open without trusting their folder. */
export interface OneTimeFileGrants {
  has(realPath: string): boolean;
}

export interface ExternalFileAccess {
  kind: ExternalFileAccessKind;
  /** The path with every link resolved. Open this one, not the one asked for. */
  realPath: string;
}

/**
 * Whether a path outside the workspace may be opened by the user. Both sides
 * are compared as real paths, so a link cannot leave a trusted folder, and
 * `/tmp` matches `/private/tmp` on macOS.
 *
 * Not for agent access, and not a workspace check: the caller decides first
 * whether the path belongs to the workspace.
 */
export function evaluateExternalFileAccess(
  absolutePath: string,
  options: {
    openableRoots: readonly string[];
    grants: OneTimeFileGrants;
  }
): ExternalFileAccess {
  const realPath = resolveRealPath(path.resolve(absolutePath));
  // A relative entry would depend on the process's working directory.
  const realRoots = options.openableRoots
    .filter((root) => path.isAbsolute(root))
    .map((root) => resolveRealPath(path.resolve(root)));

  let kind: ExternalFileAccessKind = EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED;
  if (isPathWithinAnyDirectory(realPath, realRoots)) {
    kind = EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER;
  } else if (options.grants.has(realPath)) {
    kind = EXTERNAL_FILE_ACCESS_KINDS.OPENED_ONCE;
  }
  return { kind, realPath };
}

/** `realpath` that also resolves the links above a path that does not exist. */
function resolveRealPath(absolutePath: string): string {
  const missing: string[] = [];
  let ancestor = absolutePath;
  while (!fs.existsSync(ancestor) && ancestor !== path.dirname(ancestor)) {
    missing.unshift(path.basename(ancestor));
    ancestor = path.dirname(ancestor);
  }
  return path.join(realpathOrSelf(ancestor), ...missing);
}
