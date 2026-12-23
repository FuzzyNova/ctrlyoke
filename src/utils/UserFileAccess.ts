import { EXTERNAL_FILE_ACCESS_KINDS } from "../types/DashboardConstants";
import { createExternalFileAccessCheck } from "./ExternalFileAccess";
import { evaluateFileAccess } from "./FileAccessPolicy";

export interface UserFileAccessOptions {
  workspaceRoots: readonly string[];
  ownStateRoots: readonly string[];
  /** See `ConfigurationUtils.getUserOpenableExternalRoots`. */
  openableRoots: readonly string[];
}

export interface UserFileAccess {
  allowed: boolean;
  /**
   * What to open, now or once the user approves it: the path asked for inside
   * the workspace, and its real path outside.
   */
  openPath: string;
}

export type UserFileAccessCheck = (absolutePath: string) => UserFileAccess;

/**
 * Whether VS Code may open a file for the user without asking. Workspace and
 * own-state paths are compared as written, then anything else by real path.
 * Results are remembered, so make a new check for each request.
 */
export function createUserFileAccessCheck({
  workspaceRoots,
  ownStateRoots,
  openableRoots,
}: UserFileAccessOptions): UserFileAccessCheck {
  // "Open once" in VS Code opens the file at once, so nothing is remembered.
  const checkExternal = createExternalFileAccessCheck({
    // A link outside that leads back into the workspace opens like any other.
    openableRoots: [...openableRoots, ...workspaceRoots, ...ownStateRoots],
    grants: { has: () => false },
  });
  const results = new Map<string, UserFileAccess>();
  const check = (absolutePath: string): UserFileAccess => {
    const inWorkspace = evaluateFileAccess(absolutePath, {
      workspaceRoots,
      ownStateRoots,
      approvedExternalRoots: [],
    }).allowed;
    if (inWorkspace) return { allowed: true, openPath: absolutePath };
    const { kind, realPath } = checkExternal(absolutePath);
    return {
      allowed: kind === EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER,
      openPath: realPath,
    };
  };
  return (absolutePath) => {
    let result = results.get(absolutePath);
    if (!result) {
      result = check(absolutePath);
      results.set(absolutePath, result);
    }
    return result;
  };
}
