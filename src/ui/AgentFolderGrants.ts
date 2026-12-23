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
 * `scope`'s default agent list with `folder` added, or `undefined` when it
 * already has it. When the value that scope shows is not a list, the new list
 * starts from the folders agents get now. The caller writes the result.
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

  let current: string[];
  if (Array.isArray(value)) {
    current = value.filter((root): root is string => typeof root === "string");
    if (includesRoot(current, folder)) return undefined;
  } else if (value === null) {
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
  /** The authored file the approval is recorded under. */
  workflowSourcePath: string;
  /** The workflow's own list as written: `undefined` inherits. */
  declaredRoots: readonly string[] | null | undefined;
  writeRoots(roots: string[]): Promise<void>;
}

/** Add `folder` to a workflow's list and approve it for that workflow. */
export async function addWorkflowAgentRoot(
  folder: string,
  {
    workspaceRoot,
    workflowSourcePath,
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
  await externalRootsTrustStore.setDecisions(
    ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
      workspaceRoot,
      workflowSourcePath
    ),
    [folder],
    TRUST_DECISIONS.ALLOW
  );
}
