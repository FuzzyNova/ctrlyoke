import { configService } from "../config/CtrlYokeConfigService";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../config/ExternalRootsTrustStore";
import { CONFIG_SCOPE, ConfigurationUtils } from "../utils/ConfigurationUtils";
import {
  TRUST_DECISIONS,
  type SettingWriteScope,
} from "../types/DashboardConstants";
import { readDefaultTrustedExternalRoots } from "../utils/DefaultTrustedExternalRoots";

/**
 * Giving agents one more folder, by default or for one workflow. Shared by
 * Workflow Properties, Settings, and the "Add … to prompt" offer.
 */

function includesRoot(roots: readonly string[], folder: string): boolean {
  const canonical = ExternalRootsTrustStore.canonicalizeRoot(folder);
  return roots.some(
    (root) => ExternalRootsTrustStore.canonicalizeRoot(root) === canonical
  );
}

/**
 * The folders in `next` that `previous`, a list as it was written, does not
 * have: what an edit of a list adds, and so all that the edit approves.
 */
export function externalRootsAddedBy(
  previous: unknown,
  next: readonly unknown[]
): string[] {
  const isRoot = (root: unknown): root is string =>
    typeof root === "string" && root.trim().length > 0;
  const before = Array.isArray(previous) ? previous.filter(isRoot) : [];
  return next.filter(isRoot).filter((root) => !includesRoot(before, root));
}

/**
 * `scope`'s default agent list with `folder` added, or `undefined` when it
 * already has it. When the value that scope shows is unset or `"all"`, the new
 * list starts from the folders agents get now; a `null` or malformed value
 * gives none, so the list starts empty. The caller writes the result.
 */
export function defaultAgentRootsWith(
  folder: string,
  scope: SettingWriteScope,
  workspaceRoot: string | undefined
): string[] | undefined {
  const layerValue = (layer: SettingWriteScope) =>
    configService.getLayer(layer).defaults?.trustedExternalRoots;
  let value = layerValue(scope);
  if (value === undefined && scope === CONFIG_SCOPE.WORKSPACE) {
    value = layerValue(CONFIG_SCOPE.USER);
  }

  const roots = readDefaultTrustedExternalRoots(value);
  let current: string[];
  if (Array.isArray(roots)) {
    current = roots;
    if (includesRoot(current, folder)) return undefined;
  } else if (roots === null) {
    current = [];
  } else if (scope === CONFIG_SCOPE.USER) {
    // A workspace's approved folders must not end up in the user's list.
    current = ConfigurationUtils.getTrustedExternalRootsByScope().user;
  } else {
    current = ConfigurationUtils.getAgentExternalRoots(
      ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot!)
    );
  }
  return [...new Set([...current, folder])];
}

export interface WorkflowAgentRootTarget {
  workspaceRoot: string;
  /**
   * The workflow's trust identity path. Read after the write, which gives a
   * new workflow the file its identity comes from.
   */
  getWorkflowSourcePath(): string | undefined | Promise<string | undefined>;
  /** The workflow's own list as written: `undefined` inherits. */
  declaredRoots: readonly string[] | null | undefined;
  writeRoots(roots: string[]): Promise<void>;
}

/** Add `folder` to a workflow's list and approve it for that workflow. */
export async function addWorkflowAgentRoot(
  folder: string,
  {
    workspaceRoot,
    getWorkflowSourcePath,
    declaredRoots,
    writeRoots,
  }: WorkflowAgentRootTarget
): Promise<void> {
  const current =
    declaredRoots === undefined
      ? ConfigurationUtils.getAgentExternalRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
        )
      : (declaredRoots ?? []);
  // A folder can be listed and still wait for approval.
  if (!includesRoot(current, folder)) await writeRoots([...current, folder]);
  const workflowSourcePath = await getWorkflowSourcePath();
  if (!workflowSourcePath) {
    throw new Error("Could not record the approval for this workflow.");
  }
  await externalRootsTrustStore.setDecisions(
    ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
      workspaceRoot,
      workflowSourcePath
    ),
    [folder],
    TRUST_DECISIONS.ALLOW
  );
}
