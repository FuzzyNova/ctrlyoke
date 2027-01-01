import { readFileSync } from "node:fs";
import * as path from "node:path";
import { configService } from "../config/CtrlYokeConfigService";
import type { UpdateCheckControl } from "../core/HostPorts";
import {
  MESSAGE_TYPES,
  SETTING_PATHS,
  SETTING_SCOPES,
} from "../types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  type UpdateAutomaticSetting,
} from "../types/UpdateCheckTypes";
import type { UpdateCheckStatusMessage } from "../types/WebviewMessageTypes";
import { CTRLYOKE_VERSION } from "../utils/BuildConfig";
import { isRecord } from "../utils/JsonTypeGuards";
import { UpdateCheckClient } from "../utils/UpdateCheckClient";
import {
  UpdateCheckService,
  type UpdateCheckTimerApi,
} from "../utils/UpdateCheckService";
import {
  FileUpdateCheckStateStore,
  UPDATE_CHECK_CONSENT_WORDING_VERSION,
  type UpdateCheckStateStore,
} from "../utils/UpdateCheckState";

export interface HostedUpdateCheckOptions {
  /** Folder whose `package.json` holds the installed version. */
  packageRoot: string;
  isDevBuild: boolean;
  /** Reaches every connected browser. */
  postMessage: (message: UpdateCheckStatusMessage) => void;
  runningVersion?: string;
  client?: Pick<UpdateCheckClient, "fetchLatest">;
  stateStore?: UpdateCheckStateStore;
  clock?: () => number;
  timers?: UpdateCheckTimerApi;
}

/** The version in `packageRoot`'s `package.json` as it is on disk now. */
export function readInstalledVersion(packageRoot: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(packageRoot, "package.json"), "utf8")
    );
    return isRecord(manifest) && typeof manifest.version === "string"
      ? manifest.version
      : undefined;
  } catch {
    return undefined;
  }
}

/** The user's own setting, read from the settings file as it is now. */
function readAutomaticSetting(): UpdateAutomaticSetting {
  const value = configService.getScoped(
    SETTING_PATHS.UPDATES,
    SETTING_SCOPES.USER
  )?.checkAutomatically;
  if (value === true) return UPDATE_AUTOMATIC_SETTINGS.ON;
  return value === false
    ? UPDATE_AUTOMATIC_SETTINGS.OFF
    : UPDATE_AUTOMATIC_SETTINGS.UNSET;
}

/** Connects the update checker to the settings and the dashboard. */
export class HostedUpdateCheck implements UpdateCheckControl {
  private readonly service: UpdateCheckService;
  private readonly stateStore: UpdateCheckStateStore;
  private readonly clock: () => number;
  private readonly runningVersion: string;
  private readonly unsubscribe: Array<() => void>;
  private lastPosted?: string;
  private disposed = false;

  constructor(private readonly options: HostedUpdateCheckOptions) {
    this.stateStore = options.stateStore ?? new FileUpdateCheckStateStore();
    this.clock = options.clock ?? Date.now;
    this.runningVersion = options.runningVersion ?? CTRLYOKE_VERSION;
    this.service = new UpdateCheckService({
      clock: this.clock,
      timers: options.timers ?? { setTimeout, clearTimeout },
      client: options.client ?? new UpdateCheckClient(),
      stateStore: this.stateStore,
      isAutomaticEnabled: () =>
        readAutomaticSetting() === UPDATE_AUTOMATIC_SETTINGS.ON,
      isDevBuild: options.isDevBuild,
      versions: () => ({
        runningVersion: this.runningVersion,
        installedVersion:
          readInstalledVersion(options.packageRoot) ?? this.runningVersion,
        runningNodeVersion: process.versions.node,
      }),
      // Another server may have changed the setting since the last message.
      onRefreshed: () => this.publish(),
    });
    this.unsubscribe = [
      this.service.subscribe(() => this.publish()),
      configService.subscribe(() => {
        this.service.automaticSettingChanged();
        this.publish();
      }),
    ];
  }

  start(): void {
    this.service.start();
  }

  getStatusMessage(): UpdateCheckStatusMessage {
    const automaticSetting = readAutomaticSetting();
    return {
      type: MESSAGE_TYPES.UPDATE_CHECK_STATUS_UPDATED,
      ...this.service.getSnapshot(),
      runningVersion: this.runningVersion,
      automaticSetting,
      askConsent:
        !this.options.isDevBuild &&
        automaticSetting === UPDATE_AUTOMATIC_SETTINGS.UNSET &&
        // A settings file from a newer ctrlyoke couldn't save the answer.
        !configService.isSettingsReadOnly(),
    };
  }

  refresh(): Promise<void> {
    return this.service.refresh();
  }

  async checkNow(): Promise<void> {
    await this.service.checkManually();
  }

  async answerConsent(enabled: boolean): Promise<void> {
    await configService.set(
      SETTING_PATHS.UPDATES_CHECK_AUTOMATICALLY,
      enabled,
      SETTING_SCOPES.USER
    );
    // Turning checks off keeps the record of when the user agreed.
    if (!enabled && (await this.stateStore.read()).consent) return;
    await this.stateStore.update({
      consent: {
        answeredAt: this.clock(),
        wordingVersion: UPDATE_CHECK_CONSENT_WORDING_VERSION,
      },
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribe ?? []) unsubscribe();
    this.service.dispose();
  }

  private publish(): void {
    if (this.disposed) return;
    const message = this.getStatusMessage();
    const serialized = JSON.stringify(message);
    if (serialized === this.lastPosted) return;
    this.lastPosted = serialized;
    this.options.postMessage(message);
  }
}
