import { compareVersions } from "./CtrlyokeInstallations";
import { versionSatisfies } from "./HarnessVersion";
import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "../types/UpdateCheckTypes";
import type { UpdateCheckState } from "./UpdateCheckState";

export interface UpdateCheckVersions {
  runningVersion: string;
  installedVersion: string;
  runningNodeVersion: string;
}

/** Computes what the user can do from local versions and the last registry result. */
export function evaluateUpdateCheck(
  versions: UpdateCheckVersions,
  state: Pick<UpdateCheckState, "lastSuccessfulCheck">
): UpdateCheckEvaluation {
  if (compareVersions(versions.installedVersion, versions.runningVersion) > 0) {
    return {
      status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
      installedVersion: versions.installedVersion,
      runningVersion: versions.runningVersion,
    };
  }
  const release = state.lastSuccessfulCheck;
  if (!release) return { status: UPDATE_CHECK_STATUSES.NOT_CHECKED };
  const difference = compareVersions(release.version, versions.runningVersion);
  if (difference <= 0)
    return {
      status: UPDATE_CHECK_STATUSES.UP_TO_DATE,
      latestVersion: release.version,
    };
  if (!versionSatisfies(versions.runningNodeVersion, release.nodeEngine)) {
    return {
      status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
      latestVersion: release.version,
      requiredNodeRange: release.nodeEngine,
    };
  }
  return {
    status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
    latestVersion: release.version,
  };
}
