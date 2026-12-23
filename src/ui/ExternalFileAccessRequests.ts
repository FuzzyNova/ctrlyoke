import * as fs from "fs/promises";
import { ExternalRootsTrustStore } from "../config/ExternalRootsTrustStore";
import {
  fromViewerPath,
  type ResolverWorkspaceFolder,
} from "../platform/WorkspaceViewerPath";
import {
  EXTERNAL_FILE_ACCESS_KINDS,
  EXTERNAL_FILE_TRUST_RESULTS,
} from "../types/DashboardConstants";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import { evaluateExternalFileAccess } from "../utils/ExternalFileAccess";
import { Log } from "../utils/Log";
import { oneTimeFileGrantRegistry } from "../utils/OneTimeFileGrantRegistry";
import { confirmExternalFileTrust } from "./ExternalRootsApproval";
import type { UserInteractionPort } from "./UserInteractionPort";

export interface ExternalFileAccessRequestContext {
  port: UserInteractionPort;
  workspaceRoot: string;
  namedRoots: readonly ResolverWorkspaceFolder[];
}

/**
 * The offer behind the browser viewer's refused external files: ask the user,
 * record an "Open once" grant or the trusted folder, and say whether the file
 * can now be loaded. One dialog per client and path at a time.
 */
export class ExternalFileAccessRequests {
  private readonly pending = new Map<string, Promise<boolean>>();

  request(
    clientId: string,
    viewerPath: string,
    context: ExternalFileAccessRequestContext
  ): Promise<boolean> {
    const key = `${clientId}\0${viewerPath}`;
    let pending = this.pending.get(key);
    if (!pending) {
      pending = this.offer(viewerPath, context)
        .catch((error) => {
          Log.warn(
            `[ExternalFileAccessRequests] Unable to offer "${viewerPath}": ${error}`
          );
          return false;
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return pending;
  }

  private async offer(
    viewerPath: string,
    { port, workspaceRoot, namedRoots }: ExternalFileAccessRequestContext
  ): Promise<boolean> {
    const absolutePath = fromViewerPath(viewerPath, {
      primaryRoot: workspaceRoot,
      namedRoots,
    });
    // Resolved before the dialog, so a link changed while it is open cannot
    // move an "Open once" grant to another file.
    const { kind, realPath } = evaluateExternalFileAccess(absolutePath, {
      openableRoots: ConfigurationUtils.getUserOpenableExternalRoots(
        ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
      ),
      grants: oneTimeFileGrantRegistry,
    });
    if (kind !== EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED) return true;
    const isFile = await fs.stat(realPath).then(
      (stat) => stat.isFile(),
      () => false
    );
    if (!isFile) return false;

    const result = await confirmExternalFileTrust(absolutePath, {
      port,
      workspaceRoot,
      allowOpenOnce: true,
    });
    if (result === EXTERNAL_FILE_TRUST_RESULTS.OPEN_ONCE)
      oneTimeFileGrantRegistry.grant(realPath);
    return result !== EXTERNAL_FILE_TRUST_RESULTS.DENIED;
  }
}
