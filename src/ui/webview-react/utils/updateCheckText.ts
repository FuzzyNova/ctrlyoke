import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "@root/types/UpdateCheckTypes";

/** How to load an installed version; **Restart server** in Settings doesn't. */
export const RESTART_SERVER_STEPS =
  "stop ctrlyoke server and start it again, or restart its service.";

/** The current result of the update check, in plain words. */
export function describeUpdateEvaluation(
  evaluation: UpdateCheckEvaluation
): string {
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
