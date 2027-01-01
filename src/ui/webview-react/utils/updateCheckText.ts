import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_STATUSES,
  type ServerUpdateOperation,
  type ServerUpdateState,
} from "@root/types/ServerUpdateTypes";
import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "@root/types/UpdateCheckTypes";
import {
  describeFailurePoint,
  describeServerProgress,
  UPDATE_DIALOG_TEXT,
} from "./updateDialogText";

/** How to load an installed version; **Restart server** in Settings doesn't. */
export const RESTART_SERVER_STEPS =
  "stop ctrlyoke server and start it again, or restart its service.";

/**
 * What About says: the server operation if there is one, else the result of
 * the update check. A host that can update itself sends `serverState`.
 */
export function describeUpdateStatus(
  evaluation: UpdateCheckEvaluation,
  serverState: ServerUpdateState | null,
  starting: ServerUpdateOperation | null
): string {
  if (serverState?.status === SERVER_UPDATE_STATUSES.FAILED) {
    return describeFailurePoint(serverState);
  }
  if (serverState && serverState.status !== SERVER_UPDATE_STATUSES.IDLE) {
    return describeServerProgress(serverState);
  }
  if (starting) {
    return starting === SERVER_UPDATE_OPERATIONS.UPDATE
      ? UPDATE_DIALOG_TEXT.startingUpdate
      : UPDATE_DIALOG_TEXT.startingRestart;
  }
  // The dialog says whether this host can restart itself.
  if (
    serverState &&
    evaluation.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING
  ) {
    return `Version ${evaluation.installedVersion} is installed, but ${evaluation.runningVersion} is still running.`;
  }
  return describeUpdateEvaluation(evaluation);
}

/** The current result of the update check, in plain words. */
function describeUpdateEvaluation(evaluation: UpdateCheckEvaluation): string {
  switch (evaluation.status) {
    case UPDATE_CHECK_STATUSES.NOT_CHECKED:
      return "Not checked for updates yet.";
    case UPDATE_CHECK_STATUSES.UP_TO_DATE:
      return "ctrlyoke is up to date.";
    case UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE:
      return `A newer version is available: ${evaluation.latestVersion}.`;
    case UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED:
      return `Version ${evaluation.latestVersion} is available, but it needs Node.js ${evaluation.requiredNodeRange}. Update Node.js first.`;
    case UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING:
      return `Version ${evaluation.installedVersion} is installed, but ${evaluation.runningVersion} is still running. To finish updating, ${RESTART_SERVER_STEPS}`;
  }
}
