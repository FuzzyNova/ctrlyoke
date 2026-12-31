/** Status values shared by the update checker and browser dashboard. */
export const UPDATE_CHECK_STATUSES = {
  NOT_CHECKED: "not-checked",
  UP_TO_DATE: "up-to-date",
  UPDATE_AVAILABLE: "update-available",
  NODE_UNSUPPORTED: "node-unsupported",
  INSTALLED_NOT_RUNNING: "installed-not-running",
} as const;

export type UpdateCheckStatus =
  (typeof UPDATE_CHECK_STATUSES)[keyof typeof UPDATE_CHECK_STATUSES];

export type UpdateCheckEvaluation =
  | { status: typeof UPDATE_CHECK_STATUSES.NOT_CHECKED }
  | { status: typeof UPDATE_CHECK_STATUSES.UP_TO_DATE; latestVersion: string }
  | {
      status: typeof UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE;
      latestVersion: string;
    }
  | {
      status: typeof UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED;
      latestVersion: string;
      requiredNodeRange: string;
    }
  | {
      status: typeof UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING;
      installedVersion: string;
      runningVersion: string;
    };

/** The `updates.checkAutomatically` setting; unset means not asked yet. */
export const UPDATE_AUTOMATIC_SETTINGS = {
  ON: "on",
  OFF: "off",
  UNSET: "unset",
} as const;

export type UpdateAutomaticSetting =
  (typeof UPDATE_AUTOMATIC_SETTINGS)[keyof typeof UPDATE_AUTOMATIC_SETTINGS];

/** The dashboard request an `updateCheckActionFailed` message answers. */
export const UPDATE_CHECK_ACTIONS = {
  CHECK: "check",
  CONSENT: "consent",
} as const;

export type UpdateCheckAction =
  (typeof UPDATE_CHECK_ACTIONS)[keyof typeof UPDATE_CHECK_ACTIONS];

/** What the checker knows, apart from the setting. */
export interface UpdateCheckSnapshot {
  evaluation: UpdateCheckEvaluation;
  /** When the npm registry last answered, in epoch milliseconds. */
  lastCheckedAt?: number;
  checking: boolean;
}
