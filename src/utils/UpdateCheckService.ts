import { Log } from "./Log";
import {
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
  type UpdateCheckSnapshot,
} from "../types/UpdateCheckTypes";
import {
  evaluateUpdateCheck,
  type UpdateCheckVersions,
} from "./UpdateCheckEvaluation";
import type {
  UpdateCheckState,
  UpdateCheckStateStore,
} from "./UpdateCheckState";
import type {
  UpdateCheckClient,
  UpdateCheckRelease,
} from "./UpdateCheckClient";

const START_DELAY_MS = 1_000;
/**
 * How often to re-read local versions and ask the state store whether a check is
 * due. The store allows one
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
  /** Runs after every local re-evaluation, whether or not anything changed. */
  onRefreshed?: () => void;
  log?: Pick<typeof Log, "warn">;
}

export type UpdateCheckListener = (snapshot: UpdateCheckSnapshot) => void;

/** Schedules consent-gated checks and exposes a single manual request path. */
export class UpdateCheckService {
  private timer?: UpdateCheckTimer;
  private inFlight?: Promise<UpdateCheckEvaluation>;
  private requestController?: AbortController;
  private disposed = false;
  private lastCheck?: UpdateCheckState["lastSuccessfulCheck"];
  private current: UpdateCheckSnapshot = {
    evaluation: { status: UPDATE_CHECK_STATUSES.NOT_CHECKED },
    checking: false,
  };
  private readonly listeners = new Set<UpdateCheckListener>();
  private readonly log: Pick<typeof Log, "warn">;

  constructor(private readonly options: UpdateCheckServiceOptions) {
    this.log = options.log ?? Log;
    void this.refresh();
  }

  getStatus(): UpdateCheckEvaluation {
    return this.current.evaluation;
  }

  getSnapshot(): UpdateCheckSnapshot {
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

  /**
   * Called when settings change. Turning checks off needs nothing here: every
   * request reads the setting first, and the timer keeps re-reading the
   * installed version.
   */
  automaticSettingChanged(): void {
    if (this.disposed || !this.isAutomaticCheckAllowed()) return;
    this.clearTimer();
    this.schedule(START_DELAY_MS);
  }

  /** Re-evaluates the stored result and installed version, without a request. */
  async refresh(): Promise<void> {
    if (this.disposed) return;
    try {
      const stored = (await this.options.stateStore.read()).lastSuccessfulCheck;
      // A file that can't be written must not undo this process's own result.
      if (stored && stored.checkedAt >= (this.lastCheck?.checkedAt ?? 0)) {
        this.lastCheck = stored;
      }
      this.publish();
      if (!this.disposed) this.options.onRefreshed?.();
    } catch (error) {
      this.log.warn("Could not read the update check state", error);
    }
  }

  async checkManually(): Promise<UpdateCheckEvaluation> {
    if (this.disposed)
      throw new Error("The update check service has been disposed");
    if (this.inFlight) return this.inFlight;
    return this.runCheck();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.requestController?.abort();
    this.listeners.clear();
  }

  private isAutomaticCheckAllowed(): boolean {
    return !this.options.isDevBuild && this.options.isAutomaticEnabled();
  }

  private clearTimer(): void {
    if (this.timer) this.options.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    if (this.disposed || this.timer) return;
    this.timer = this.options.timers.setTimeout(() => {
      this.timer = undefined;
      void this.tick();
    }, delayMs);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  private async tick(): Promise<void> {
    if (this.disposed) return;
    if (this.isAutomaticCheckAllowed()) {
      try {
        const claimed = await this.options.stateStore.claimAutomaticAttempt(
          this.options.clock()
        );
        // Read again: claiming can wait on another server's lock.
        if (claimed && !this.disposed && this.isAutomaticCheckAllowed()) {
          await this.runCheck();
        }
      } catch (error) {
        this.log.warn("Automatic npm update check failed", error);
      }
    }
    await this.refresh();
    this.schedule(DUE_POLL_INTERVAL_MS);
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
        const lastSuccessfulCheck = {
          checkedAt: this.options.clock(),
          version: release.version,
          nodeEngine: release.nodeEngine,
        };
        await this.options.stateStore.update({ lastSuccessfulCheck });
        // Not the stored state: a file owned by a newer ctrlyoke stays unwritten.
        this.lastCheck = lastSuccessfulCheck;
        return evaluateUpdateCheck(this.options.versions(), {
          lastSuccessfulCheck,
        });
      })
      .finally(() => {
        if (this.inFlight === operation) this.inFlight = undefined;
        if (this.requestController === controller)
          this.requestController = undefined;
        this.publish();
      });
    this.inFlight = operation;
    this.publish();
    return operation;
  }

  private publish(): void {
    if (this.disposed) return;
    const next: UpdateCheckSnapshot = {
      evaluation: evaluateUpdateCheck(this.options.versions(), {
        lastSuccessfulCheck: this.lastCheck,
      }),
      ...(this.lastCheck ? { lastCheckedAt: this.lastCheck.checkedAt } : {}),
      checking: this.inFlight !== undefined,
    };
    const changed = JSON.stringify(next) !== JSON.stringify(this.current);
    this.current = next;
    if (changed) for (const listener of this.listeners) listener(next);
  }
}
