import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_PREFLIGHT_REASONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
  type ServerUpdateFailure,
  type ServerUpdateOperation,
  type ServerUpdateStage,
  type ServerUpdateState,
} from "@root/types/ServerUpdateTypes";
import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "@root/types/UpdateCheckTypes";
import { pluralize } from "./string";

export const UPDATE_DIALOG_TEXT = {
  updateTitle: "Update ctrlyoke",
  restartTitle: "Restart to finish updating",
  updateFailedTitle: "Update failed",
  restartFailedTitle: "Restart failed",
  updateAndRestart: "Update and restart",
  updateWhenIdle: "Update when idle",
  restartNow: "Restart now",
  restartWhenIdle: "Restart when idle",
  cancel: "Cancel",
  close: "Close",
  tryAgain: "Try again",
  whatsNew: "What's new",
  checkingUpdate: "Checking whether ctrlyoke can update itself…",
  checkingRestart: "Checking whether the server can restart itself…",
  offerUpdate:
    "ctrlyoke can install this version and restart the server for you.",
  offerRestart: "The new version is installed. Restart the server to use it.",
  whenIdleHint: "The “when idle” button waits until no workflow is running.",
  startingUpdate: "Starting the update…",
  startingRestart: "Starting the restart…",
  canClose: "You can close this. It continues on the server.",
  runByHand: "To update, run this command in a terminal:",
  fixByHand: "To fix this by hand, run this command in a terminal:",
  copyCommand: "Copy install command",
  outputLabel: "Output from the failed step",
  serverRunning: "The server is still running.",
  serverStopped: "The server has stopped.",
} as const;

/** When the plain install command isn't the right one for this installation. */
export function describeInstallByHandHint(reason: string): string | undefined {
  switch (reason) {
    case SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE:
      return "If ctrlyoke was installed with sudo, put sudo in front of the command.";
    case SERVER_UPDATE_PREFLIGHT_REASONS.NOT_GLOBAL_INSTALL:
      return "If ctrlyoke was installed another way, such as with pnpm, in a project, or with sudo, update it that way instead.";
    default:
      return undefined;
  }
}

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

/** A server operation that is waiting or running. */
export type ActiveServerUpdateState = Exclude<
  ServerUpdateState,
  | { status: typeof SERVER_UPDATE_STATUSES.IDLE }
  | { status: typeof SERVER_UPDATE_STATUSES.FAILED }
>;

const isUpdate = (operation: ServerUpdateOperation): boolean =>
  operation === SERVER_UPDATE_OPERATIONS.UPDATE;

export function describeRunningWorkflows(
  count: number,
  operation: ServerUpdateOperation
): string {
  const action = isUpdate(operation)
    ? UPDATE_DIALOG_TEXT.updateAndRestart
    : UPDATE_DIALOG_TEXT.restartNow;
  const one = count === 1;
  return `${pluralize(count, "workflow")} ${one ? "is" : "are"} running now. “${action}” stops ${one ? "it" : "them"}.`;
}

export function describeOpenTerminals(count: number): string {
  return `${pluralize(count, "open terminal")} will close.`;
}

/** What the server is doing, in a sentence or two. */
export function describeServerProgress(state: ActiveServerUpdateState): string {
  const version = state.version ? `version ${state.version}` : undefined;
  switch (state.status) {
    case SERVER_UPDATE_STATUSES.WAITING: {
      const waiting = `Waiting for ${pluralize(state.runningWorkflows, "workflow")} to finish.`;
      if (!isUpdate(state.operation)) {
        return `${waiting} The server then restarts into ${version}.`;
      }
      return state.installed
        ? `${waiting} Version ${state.version} is downloaded. The server then restarts into it.`
        : `${waiting} ctrlyoke then updates to ${version} and restarts.`;
    }
    case SERVER_UPDATE_STATUSES.INSTALLING:
      return `Installing ${version ?? "the update"}. The server is still running.`;
    case SERVER_UPDATE_STATUSES.CHECKING:
      return `Checking ${version ?? "the new version"} before the restart.`;
    case SERVER_UPDATE_STATUSES.RESTARTING:
      return `Restarting the server with ${version}.`;
  }
}

const UPDATE_FAILURE_POINTS: Record<ServerUpdateStage, string> = {
  [SERVER_UPDATE_STAGES.PREFLIGHT]:
    "The update failed before the install started.",
  [SERVER_UPDATE_STAGES.INSTALL]:
    "The update failed while installing the new version.",
  [SERVER_UPDATE_STAGES.CHECK]:
    "The update failed while checking the new version.",
  [SERVER_UPDATE_STAGES.RESTART]:
    "The update failed while restarting the server.",
};

const RESTART_FAILURE_POINTS: Record<ServerUpdateStage, string> = {
  [SERVER_UPDATE_STAGES.PREFLIGHT]: "The restart failed before it started.",
  [SERVER_UPDATE_STAGES.INSTALL]: "The restart failed before it started.",
  [SERVER_UPDATE_STAGES.CHECK]:
    "The restart failed while checking the installed version.",
  [SERVER_UPDATE_STAGES.RESTART]:
    "The restart failed while restarting the server.",
};

export function describeFailurePoint(failure: ServerUpdateFailure): string {
  return (
    isUpdate(failure.operation) ? UPDATE_FAILURE_POINTS : RESTART_FAILURE_POINTS
  )[failure.stage];
}

/** How the header button, the phone menu, and About show the update. */
export interface UpdateIndicator {
  label: string;
  /** Codicon name. */
  icon: string;
  /** The icon turns while the server works. */
  spin: boolean;
  busy: boolean;
  failed: boolean;
}

/** `null` when there is nothing to show. */
export function getUpdateIndicator(
  evaluation: UpdateCheckEvaluation | undefined,
  serverState: ServerUpdateState | null,
  starting: ServerUpdateOperation | null
): UpdateIndicator | null {
  if (!evaluation) return null;
  const idle = { spin: false, busy: false, failed: false };
  const busy = { icon: "sync", spin: true, busy: true, failed: false };
  switch (serverState?.status) {
    case SERVER_UPDATE_STATUSES.WAITING:
      return {
        ...busy,
        icon: "watch",
        spin: false,
        label: `${isUpdate(serverState.operation) ? "Update" : "Restart"} waiting for ${pluralize(serverState.runningWorkflows, "workflow")}`,
      };
    case SERVER_UPDATE_STATUSES.INSTALLING:
      return { ...busy, label: "Installing update" };
    case SERVER_UPDATE_STATUSES.CHECKING:
      return { ...busy, label: "Checking update" };
    case SERVER_UPDATE_STATUSES.RESTARTING:
      return { ...busy, label: "Restarting server" };
    case SERVER_UPDATE_STATUSES.FAILED:
      return {
        ...idle,
        failed: true,
        icon: "error",
        label: isUpdate(serverState.operation)
          ? UPDATE_DIALOG_TEXT.updateFailedTitle
          : UPDATE_DIALOG_TEXT.restartFailedTitle,
      };
  }
  if (starting) {
    return {
      ...busy,
      label: isUpdate(starting) ? "Starting update" : "Starting restart",
    };
  }
  return isActionableUpdate(evaluation)
    ? {
        ...idle,
        icon: "cloud-download",
        label: getUpdateButtonLabel(evaluation),
      }
    : null;
}
