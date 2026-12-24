import * as fs from "node:fs";
import * as path from "node:path";
import {
  isPathWithinAnyDirectory,
  realpathOrSelf,
} from "../../utils/PathSecurity";
import {
  fromViewerPath,
  viewerRootPaths,
  type ViewerRootContext,
} from "../../platform/WorkspaceViewerPath";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { runtimeTrustedRootRegistry } from "../../utils/RuntimeTrustedRootRegistry";

export interface WorkspacePathContext {
  readonly workspaceRoot: string;
  readonly namedRoots: readonly ResolverWorkspaceFolder[];
  /** Replaces the workspace roots as the boundary; see `workspaceTrustedRoots`. */
  readonly trustedRoots?: readonly string[];
}

/**
 * The workspace's own roots plus the worktrees ctrlyoke's runs hold right now.
 * Read it per request: worktree roots come and go with their runs. Folders the
 * user merely trusts are never in it.
 */
export function workspaceTrustedRoots(context: ViewerRootContext): string[] {
  return [
    ...viewerRootPaths(context),
    ...runtimeTrustedRootRegistry.getRoots(),
  ];
}

/** The directories a path must stay inside, as absolute paths. */
export function containmentRoots(context: WorkspacePathContext): string[] {
  return (
    context.trustedRoots?.map((root) => path.resolve(root)) ??
    viewerRootPaths({
      primaryRoot: context.workspaceRoot,
      namedRoots: context.namedRoots,
    })
  );
}

/** Resolve a viewer path only when both its lexical and real path stay in a workspace root. */
export function safeResolveWorkspacePath(
  viewerPath: string,
  context: WorkspacePathContext,
  options: { preserveLexicalPath?: boolean } = {}
): string | null {
  const roots = containmentRoots(context);
  const resolved = fromViewerPath(viewerPath, {
    primaryRoot: context.workspaceRoot,
    namedRoots: context.namedRoots,
  });
  if (!isPathWithinAnyDirectory(resolved, roots)) return null;
  const realRoots = roots.map(realpathOrSelf);

  try {
    const realResolved = fs.realpathSync(resolved);
    if (!isPathWithinAnyDirectory(realResolved, realRoots)) return null;
    return options.preserveLexicalPath ? resolved : realResolved;
  } catch {
    // A new file may not exist yet. Resolve its closest existing ancestor so
    // an intermediate symlink cannot escape the trusted root.
    let ancestor = path.dirname(resolved);
    while (ancestor !== path.dirname(ancestor)) {
      try {
        const realAncestor = fs.realpathSync(ancestor);
        if (!isPathWithinAnyDirectory(realAncestor, realRoots)) return null;
        return resolved;
      } catch {
        ancestor = path.dirname(ancestor);
      }
    }
    return resolved;
  }
}
