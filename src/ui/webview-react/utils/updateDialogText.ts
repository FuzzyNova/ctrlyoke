import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "@root/types/UpdateCheckTypes";

export function isActionableUpdate(
  evaluation: UpdateCheckEvaluation | undefined
): boolean {
  return (
    evaluation?.status === UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE ||
    evaluation?.status === UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED ||
    evaluation?.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING
  );
}

export function getUpdateButtonLabel(
  evaluation: UpdateCheckEvaluation
): string {
  switch (evaluation.status) {
    case UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE:
      return `Update available: ${evaluation.latestVersion}`;
    case UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED:
      return `Update ${evaluation.latestVersion} needs newer Node.js`;
    case UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING:
      return `Restart to finish updating to ${evaluation.installedVersion}`;
    case UPDATE_CHECK_STATUSES.NOT_CHECKED:
    case UPDATE_CHECK_STATUSES.UP_TO_DATE:
      return "Update status";
  }
}

export function getUpdateVersion(
  evaluation: UpdateCheckEvaluation
): string | null {
  switch (evaluation.status) {
    case UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE:
    case UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED:
      return evaluation.latestVersion;
    case UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING:
      return evaluation.installedVersion;
    case UPDATE_CHECK_STATUSES.NOT_CHECKED:
    case UPDATE_CHECK_STATUSES.UP_TO_DATE:
      return null;
  }
}

export const UPDATE_RESTART_INSTRUCTION =
  "After installing, stop ctrlyoke server and start it again, or restart its service.";
