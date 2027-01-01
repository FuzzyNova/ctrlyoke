/** Contracts for updating and restarting `ctrlyoke server` in place. */
import type { PROCESS_REPLACEMENT_STATUSES } from "./DashboardConstants";

/** Why one-click update isn't possible on this machine. */
export const SERVER_UPDATE_PREFLIGHT_REASONS = {
  DEV_BUILD: "One-click update isn't available in a development build.",
  UNSUPPORTED_INSTALL: "One-click update is only available for npm installs.",
  EXECVE_UNAVAILABLE:
    "ctrlyoke can't restart itself here. That needs Linux or macOS, and Node.js 22.15 or later.",
  NPM_NOT_FOUND: "npm could not be found for this Node.js installation.",
  NOT_GLOBAL_INSTALL: "This ctrlyoke package is not in npm's global folder.",
  NOT_WRITABLE: "The npm installation folders are not writable by this user.",
  CHECK_FAILED: "The npm installation could not be checked safely.",
} as const;

export type ServerUpdatePreflightReason =
  (typeof SERVER_UPDATE_PREFLIGHT_REASONS)[keyof typeof SERVER_UPDATE_PREFLIGHT_REASONS];

export type ServerUpdatePreflight =
  | {
      possible: true;
      npmPath: string;
      /** The installed package, by its real path. */
      packageRoot: string;
      /** npm's global `bin` folder. */
      binDir: string;
    }
  | { possible: false; reason: ServerUpdatePreflightReason };

/** What a request to replace the server process came to. */
export type ProcessReplacementResult =
  | {
      status:
        | typeof PROCESS_REPLACEMENT_STATUSES.NOT_SUPPORTED
        | typeof PROCESS_REPLACEMENT_STATUSES.SHUTTING_DOWN
        | typeof PROCESS_REPLACEMENT_STATUSES.REPLACED
        | typeof PROCESS_REPLACEMENT_STATUSES.STOPPED;
    }
  | {
      status: typeof PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED;
      reason: string;
    };

export const SERVER_UPDATE_OPERATIONS = {
  /** Install the available release, then restart into it. */
  UPDATE: "update",
  /** Restart into a newer version that is already installed. */
  RESTART: "restart",
} as const;

export type ServerUpdateOperation =
  (typeof SERVER_UPDATE_OPERATIONS)[keyof typeof SERVER_UPDATE_OPERATIONS];

export const SERVER_UPDATE_STATUSES = {
  IDLE: "idle",
  WAITING: "waiting",
  INSTALLING: "installing",
  CHECKING: "checking",
  RESTARTING: "restarting",
  FAILED: "failed",
} as const;

/** The step a failed operation stopped at. */
export const SERVER_UPDATE_STAGES = {
  PREFLIGHT: "preflight",
  INSTALL: "install",
  CHECK: "check",
  RESTART: "restart",
} as const;

export type ServerUpdateStage =
  (typeof SERVER_UPDATE_STAGES)[keyof typeof SERVER_UPDATE_STAGES];

export interface ServerUpdateFailure {
  status: typeof SERVER_UPDATE_STATUSES.FAILED;
  operation: ServerUpdateOperation;
  stage: ServerUpdateStage;
  message: string;
  /** The version the operation was moving to, once known. */
  version?: string;
  /** The version installed when the operation failed. */
  versionOnDisk?: string;
  /** The end of npm's or the new version's output. */
  output?: string;
  /** A terminal command that completes or repairs the update. */
  repairCommand?: string;
  /** The failure left the server shutting down, so nothing is serving. */
  serverStopped?: boolean;
}

export type ServerUpdateState =
  | { status: typeof SERVER_UPDATE_STATUSES.IDLE }
  | {
      status: typeof SERVER_UPDATE_STATUSES.WAITING;
      operation: ServerUpdateOperation;
      version: string;
      /**
       * True when nothing is left to download: the new version is downloaded
       * and checked, or it is already installed and only the restart remains.
       */
      installed: boolean;
      runningWorkflows: number;
    }
  | {
      status:
        | typeof SERVER_UPDATE_STATUSES.INSTALLING
        | typeof SERVER_UPDATE_STATUSES.CHECKING;
      operation: ServerUpdateOperation;
      /** Unknown until the update check has been read. */
      version?: string;
    }
  | {
      status: typeof SERVER_UPDATE_STATUSES.RESTARTING;
      operation: ServerUpdateOperation;
      version: string;
    }
  | ServerUpdateFailure;

export interface ServerUpdateOptions {
  /** Wait until no workflow is running instead of stopping the running ones. */
  whenIdle?: boolean;
}
