import { Log } from "./Log";
import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "../types/UpdateCheckTypes";
import {
  evaluateUpdateCheck,
  type UpdateCheckVersions,
} from "./UpdateCheckEvaluation";
import type { UpdateCheckStateStore } from "./UpdateCheckState";
import type {
  UpdateCheckClient,
  UpdateCheckRelease,
} from "./UpdateCheckClient";

const START_DELAY_MS = 1_000;
/**
 * How often to ask the state store whether a check is due. The store allows one
 * a day across restarts and servers, so a timer of a full day could leave
 * almost two days between checks when the last one came from another server.
 */
const DUE_POLL_INTERVAL_MS = 60 * 60 * 1000;
export type UpdateCheckTimer = ReturnType<typeof setTimeout>;
export interface UpdateCheckTimerApi {
  setTimeout(callback: () => void, delayMs: number): UpdateCheckTimer;
  clearTimeout(timer: UpdateCheckTimer): void;
}

export interface UpdateCheckServiceOptions {
  clock: () => number;
  timers: UpdateCheckTimerApi;
  client: Pick<UpdateCheckClient, "fetchLatest">;
  stateStore: UpdateCheckStateStore;
  isAutomaticEnabled: () => boolean;
  isDevBuild: boolean;
  versions: () => UpdateCheckVersions;
  log?: Pick<typeof Log, "warn">;
}

export type UpdateCheckListener = (status: UpdateCheckEvaluation) => void;

/** Schedules consent-gated checks and exposes a single manual request path. */
export class UpdateCheckService {
  private timer?: UpdateCheckTimer;
  private inFlight?: Promise<UpdateCheckEvaluation>;
  private requestController?: AbortController;
  private disposed = false;
  private current: UpdateCheckEvaluation = {
    status: UPDATE_CHECK_STATUSES.NOT_CHECKED,
  };
  private readonly listeners = new Set<UpdateCheckListener>();
  private readonly log: Pick<typeof Log, "warn">;

  constructor(private readonly options: UpdateCheckServiceOptions) {
    this.log = options.log ?? Log;
    void options.stateStore
      .read()
      .then((state) =>
        this.publish(evaluateUpdateCheck(options.versions(), state))
      )
      .catch(() => undefined);
  }

  getStatus(): UpdateCheckEvaluation {
    return this.current;
  }

  subscribe(listener: UpdateCheckListener): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    this.schedule(START_DELAY_MS);
  }

  /** Called when the user enables automatic checks while this service is alive. */
  automaticSettingChanged(): void {
    if (this.disposed) return;
    if (!this.options.isAutomaticEnabled()) {
      if (this.timer) this.options.timers.clearTimeout(this.timer);
      this.timer = undefined;
      return;
    }
    this.schedule(START_DELAY_MS);
  }

  async checkManually(): Promise<UpdateCheckEvaluation> {
    if (this.disposed)
      throw new Error("The update check service has been disposed");
    if (this.inFlight) return this.inFlight;
    return this.runCheck();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) this.options.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.requestController?.abort();
    this.listeners.clear();
  }

  private schedule(delayMs: number): void {
    if (this.disposed || this.timer) return;
    this.timer = this.options.timers.setTimeout(() => {
      this.timer = undefined;
      void this.runAutomaticCheck();
    }, delayMs);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  private async runAutomaticCheck(): Promise<void> {
    if (this.disposed) return;
    if (!this.options.isDevBuild && this.options.isAutomaticEnabled()) {
      try {
        const claimed = await this.options.stateStore.claimAutomaticAttempt(
          this.options.clock()
        );
        if (claimed) await this.runCheck();
        else {
          const state = await this.options.stateStore.read();
          this.publish(evaluateUpdateCheck(this.options.versions(), state));
        }
      } catch (error) {
        this.log.warn("Automatic npm update check failed", error);
      }
    }
    if (
      !this.disposed &&
      !this.options.isDevBuild &&
      this.options.isAutomaticEnabled()
    ) {
      this.schedule(DUE_POLL_INTERVAL_MS);
    }
  }

  private runCheck(): Promise<UpdateCheckEvaluation> {
    if (this.inFlight) return this.inFlight;
    const controller = new AbortController();
    this.requestController = controller;
    const operation = this.options.client
      .fetchLatest(controller.signal)
      .then(async (release: UpdateCheckRelease) => {
        if (this.disposed)
          throw new Error("The update check service has been disposed");
        const checkedAt = this.options.clock();
        const lastSuccessfulCheck = {
          checkedAt,
          version: release.version,
          nodeEngine: release.nodeEngine,
        };
        await this.options.stateStore.update({ lastSuccessfulCheck });
        // Not the stored state: a file owned by a newer ctrlyoke stays unwritten.
        const evaluated = evaluateUpdateCheck(this.options.versions(), {
          lastSuccessfulCheck,
        });
        this.publish(evaluated);
        return evaluated;
      })
      .finally(() => {
        if (this.inFlight === operation) this.inFlight = undefined;
        if (this.requestController === controller)
          this.requestController = undefined;
      });
    this.inFlight = operation;
    return operation;
  }

  private publish(status: UpdateCheckEvaluation): void {
    const changed = JSON.stringify(status) !== JSON.stringify(this.current);
    this.current = status;
    if (changed) for (const listener of this.listeners) listener(status);
  }
}
