/**
 * Updates `ctrlyoke server` and restarts it into the new version: preflight,
 * install to the side, smoke test, swap it in, announce, and replace the
 * process. The installed package doesn't change, and the server doesn't stop,
 * until the new version has passed its checks.
 */
import type {
  ServerUpdateControl,
  UpdateCheckControl,
} from "../core/HostPorts";
import { PROCESS_REPLACEMENT_STATUSES } from "../types/DashboardConstants";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_PREFLIGHT_REASONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
  type ProcessReplacementResult,
  type ServerUpdateFailure,
  type ServerUpdateOperation,
  type ServerUpdateOptions,
  type ServerUpdatePreflight,
  type ServerUpdateStage,
  type ServerUpdateState,
} from "../types/ServerUpdateTypes";
import { UPDATE_CHECK_STATUSES } from "../types/UpdateCheckTypes";
import { getErrorMessage } from "../utils/ErrorUtils";
import { Log } from "../utils/Log";
import { installServerUpdate } from "../utils/ServerUpdateInstaller";
import { checkServerUpdatePreflight } from "../utils/ServerUpdatePreflight";
import { smokeTestServerUpdate } from "../utils/ServerUpdateSmokeTest";
import type { StagedServerUpdate } from "../utils/ServerUpdateStaging";
import type { UpdateCheckTimerApi } from "../utils/UpdateCheckService";
import { readInstalledVersion } from "./HostedUpdateCheck";

const IDLE_POLL_INTERVAL_MS = 1_000;

export const SERVER_UPDATE_MESSAGES = {
  NO_UPDATE: "There is no update to install.",
  NOTHING_INSTALLED: "No newer version is waiting for a restart.",
  RESTART_UNSUPPORTED:
    "This Node.js version can't restart the server. Stop ctrlyoke server and start it again.",
  INSTALL_FAILED: "npm couldn't install the new version.",
  SMOKE_FAILED:
    "The new version didn't pass its check, so the server wasn't restarted.",
  SWAP_FAILED: "The new version couldn't be moved into place.",
  NOT_REPLACED: "The server couldn't restart.",
  STOPPED:
    "The server stopped without restarting. Start ctrlyoke server again.",
} as const;

/** The command that installs one release of ctrlyoke. */
export function formatInstallCommand(version: string): string {
  return `npm install -g ctrlyoke@${version}`;
}

/** How the process is replaced, which only the server command knows. */
export interface ServerProcessReplacer {
  /** Whether this Node.js and platform can replace a process. */
  isSupported(): boolean;
  /** Why replacing would fail now, or nothing. */
  check(): string | undefined;
  /**
   * Stops the server and starts it again in this process. Refuses new work
   * before returning, and never resolves once the process has been replaced.
   */
  replace(): Promise<ProcessReplacementResult>;
  /** Writes to the terminal, and so to the service's log. */
  print(message: string): void;
}

export interface ServerUpdateServiceOptions {
  updateCheck: Pick<UpdateCheckControl, "getStatusMessage" | "refresh">;
  replacer: ServerProcessReplacer;
  packageRoot: string;
  /** This server's ID, which marks the staging folder it leaves behind. */
  hostInstanceId: string;
  isDevBuild: boolean;
  countRunningWorkflows(): number;
  /**
   * Readies the restart and returns what tells the browsers about it, which is
   * called only if the restart goes ahead.
   */
  prepareRestart(version: string): Promise<() => void>;
  preflight?: typeof checkServerUpdatePreflight;
  install?: typeof installServerUpdate;
  smokeTest?: typeof smokeTestServerUpdate;
  installedVersion?: (packageRoot: string) => string | undefined;
  timers?: UpdateCheckTimerApi;
}

type FailureDetails = Pick<
  ServerUpdateFailure,
  "version" | "output" | "repairCommand" | "serverStopped"
>;

/** Ends an operation in the failed state. */
class StageFailure extends Error {
  constructor(
    readonly stage: ServerUpdateStage,
    message: string,
    readonly details: FailureDetails = {}
  ) {
    super(message);
  }
}

export class ServerUpdateService implements ServerUpdateControl {
  private state: ServerUpdateState = { status: SERVER_UPDATE_STATUSES.IDLE };
  private readonly listeners = new Set<(state: ServerUpdateState) => void>();
  /** Ends the wait for running workflows; set only while waiting. */
  private endWait?: (idle: boolean) => void;
  /** The downloaded version that isn't in place yet, or was just put there. */
  private staged?: StagedServerUpdate;
  private disposed = false;

  constructor(private readonly options: ServerUpdateServiceOptions) {}

  getState(): ServerUpdateState {
    return this.state;
  }

  subscribe(listener: (state: ServerUpdateState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** True from the first step after any wait until the operation ends. */
  isApplying(): boolean {
    return (
      this.state.status === SERVER_UPDATE_STATUSES.INSTALLING ||
      this.state.status === SERVER_UPDATE_STATUSES.CHECKING ||
      this.state.status === SERVER_UPDATE_STATUSES.RESTARTING
    );
  }

  canRestart(): boolean {
    return this.options.replacer.isSupported();
  }

  async preflight(): Promise<ServerUpdatePreflight> {
    if (this.options.isDevBuild) {
      return {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.DEV_BUILD,
      };
    }
    return (this.options.preflight ?? checkServerUpdatePreflight)();
  }

  updateAndRestart(
    options: ServerUpdateOptions = {}
  ): Promise<ServerUpdateState> {
    return this.begin(SERVER_UPDATE_OPERATIONS.UPDATE, options);
  }

  restartToFinishUpdate(
    options: ServerUpdateOptions = {}
  ): Promise<ServerUpdateState> {
    return this.begin(SERVER_UPDATE_OPERATIONS.RESTART, options);
  }

  cancelWaiting(): boolean {
    if (!this.endWait) return false;
    this.endWait(false);
    this.discardStaged();
    this.setState({ status: SERVER_UPDATE_STATUSES.IDLE });
    return true;
  }

  dismissFailure(): boolean {
    if (this.state.status !== SERVER_UPDATE_STATUSES.FAILED) return false;
    this.setState({ status: SERVER_UPDATE_STATUSES.IDLE });
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.endWait?.(false);
    // Does nothing once it is in place, as it is while this server restarts.
    this.discardStaged();
  }

  private discardStaged(): void {
    this.staged?.discard();
    this.staged = undefined;
  }

  private async begin(
    operation: ServerUpdateOperation,
    { whenIdle = false }: ServerUpdateOptions
  ): Promise<ServerUpdateState> {
    const busy =
      this.state.status === SERVER_UPDATE_STATUSES.WAITING || this.isApplying();
    if (busy || this.disposed) return this.state;
    // Set before the first await, so a second request finds this one.
    this.setStep(operation, operation === SERVER_UPDATE_OPERATIONS.RESTART);
    try {
      await this.run(operation, whenIdle);
    } catch (error) {
      await this.fail(operation, error);
    }
    return this.state;
  }

  private async run(
    operation: ServerUpdateOperation,
    whenIdle: boolean
  ): Promise<void> {
    const updating = operation === SERVER_UPDATE_OPERATIONS.UPDATE;
    const first = await this.readUpdateCheck();
    const offered =
      first.evaluation.status ===
      (updating
        ? UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE
        : UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING);
    if (!offered) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.PREFLIGHT,
        updating
          ? SERVER_UPDATE_MESSAGES.NO_UPDATE
          : SERVER_UPDATE_MESSAGES.NOTHING_INSTALLED
      );
    }
    if (!updating && !this.options.replacer.isSupported()) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.RESTART,
        SERVER_UPDATE_MESSAGES.RESTART_UNSUPPORTED
      );
    }
    const oldVersion = first.runningVersion;
    let target =
      first.evaluation.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING
        ? first.evaluation.installedVersion
        : first.evaluation.status === UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE
          ? first.evaluation.latestVersion
          : oldVersion;
    /** True once the new version is the installed one, not a staged copy. */
    let onDisk = !updating;

    for (;;) {
      if (whenIdle) {
        const ready = onDisk || this.staged !== undefined;
        if (!(await this.waitForIdle(operation, target, ready))) return;
        this.setStep(operation, ready, target);
      }
      // Read again: a wait can be long, and another server shares the install.
      const { evaluation } = await this.readUpdateCheck();
      if (this.disposed) return;
      if (evaluation.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING) {
        this.discardStaged();
        target = evaluation.installedVersion;
        onDisk = true;
      } else if (!onDisk) {
        if (evaluation.status !== UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE) {
          throw new StageFailure(
            SERVER_UPDATE_STAGES.PREFLIGHT,
            SERVER_UPDATE_MESSAGES.NO_UPDATE
          );
        }
        target = evaluation.latestVersion;
        if (this.staged?.version !== target) {
          this.discardStaged();
          await this.install(operation, target);
        }
      }
      if (this.disposed) return;

      const versionBeforeCheck = this.installedVersion();
      await this.verify(operation, target, oldVersion);
      if (this.disposed) return;
      const announce = await this.prepareRestart(target);
      if (this.disposed) return;
      // Nothing from here to the replacer refusing new work awaits, so no run
      // can start between this count and the shutdown.
      if (whenIdle && this.options.countRunningWorkflows() > 0) continue;
      // Another server installed something meanwhile: look again.
      if (this.installedVersion() !== versionBeforeCheck) continue;
      return this.restart(operation, target, oldVersion, announce);
    }
  }

  private installedVersion(): string | undefined {
    return (this.options.installedVersion ?? readInstalledVersion)(
      this.options.packageRoot
    );
  }

  private async readUpdateCheck() {
    await this.options.updateCheck.refresh();
    return this.options.updateCheck.getStatusMessage();
  }

  private async install(
    operation: ServerUpdateOperation,
    version: string
  ): Promise<void> {
    this.setStep(operation, false, version);
    const byHand = formatInstallCommand(version);
    const preflight = await this.preflight();
    if (!preflight.possible) {
      throw new StageFailure(SERVER_UPDATE_STAGES.PREFLIGHT, preflight.reason, {
        version,
        repairCommand: byHand,
      });
    }
    if (this.disposed) return;
    const result = await (this.options.install ?? installServerUpdate)({
      npmPath: preflight.npmPath,
      version,
      packageRoot: preflight.packageRoot,
      binDir: preflight.binDir,
      hostInstanceId: this.options.hostInstanceId,
    });
    if (!result.ok) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.INSTALL,
        SERVER_UPDATE_MESSAGES.INSTALL_FAILED,
        { version, output: result.output, repairCommand: byHand }
      );
    }
    if (this.disposed) result.staged.discard();
    else this.staged = result.staged;
  }

  /** The smoke test of the staged copy, or else of the installed version. */
  private async verify(
    operation: ServerUpdateOperation,
    version: string,
    oldVersion: string
  ): Promise<void> {
    this.setState({
      status: SERVER_UPDATE_STATUSES.CHECKING,
      operation,
      version,
    });
    const staged = this.staged;
    const smoke = await (this.options.smokeTest ?? smokeTestServerUpdate)(
      staged?.root ?? this.options.packageRoot,
      process.execPath,
      version
    );
    if (!smoke.ok) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.CHECK,
        SERVER_UPDATE_MESSAGES.SMOKE_FAILED,
        {
          version,
          output: smoke.output,
          // A broken staged copy changed nothing; a broken install needs repair.
          ...(staged
            ? {}
            : { repairCommand: formatInstallCommand(oldVersion) }),
        }
      );
    }
  }

  private async prepareRestart(version: string): Promise<() => void> {
    try {
      return await this.options.prepareRestart(version);
    } catch (error) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.RESTART,
        getErrorMessage(error),
        { version }
      );
    }
  }

  /** Swaps the staged copy in and replaces the process. */
  private async restart(
    operation: ServerUpdateOperation,
    version: string,
    oldVersion: string,
    announce: () => void
  ): Promise<void> {
    const staged = this.staged;
    const byHand = { version, repairCommand: formatInstallCommand(version) };
    try {
      staged?.swap();
    } catch (error) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.INSTALL,
        `${SERVER_UPDATE_MESSAGES.SWAP_FAILED} ${getErrorMessage(error)}`,
        byHand
      );
    }
    let result: ProcessReplacementResult;
    try {
      const problem = this.options.replacer.check();
      if (problem) {
        throw new StageFailure(SERVER_UPDATE_STAGES.RESTART, problem, byHand);
      }
      this.options.replacer.print(
        `Restarting ctrlyoke ${oldVersion} as ${version}. If the new version doesn't start, reinstall the old one with:\n  ${formatInstallCommand(oldVersion)}`
      );
      this.setState({
        status: SERVER_UPDATE_STATUSES.RESTARTING,
        operation,
        version,
      });
      announce();
      result = await this.options.replacer.replace();
    } catch (error) {
      this.swapBack(staged);
      throw error;
    }
    switch (result.status) {
      // Only a test's stand-in returns from a replacement.
      case PROCESS_REPLACEMENT_STATUSES.REPLACED:
        return;
      // The server keeps running, so it goes back to the version it loaded.
      case PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED:
        this.swapBack(staged);
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          result.reason,
          byHand
        );
      case PROCESS_REPLACEMENT_STATUSES.NOT_SUPPORTED:
        this.swapBack(staged);
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          SERVER_UPDATE_MESSAGES.RESTART_UNSUPPORTED,
          byHand
        );
      // A shutdown has begun: the new version stays for the next start.
      case PROCESS_REPLACEMENT_STATUSES.STOPPED:
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          SERVER_UPDATE_MESSAGES.STOPPED,
          { version, serverStopped: true }
        );
      case PROCESS_REPLACEMENT_STATUSES.SHUTTING_DOWN:
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          SERVER_UPDATE_MESSAGES.NOT_REPLACED,
          { version, serverStopped: true }
        );
    }
  }

  private swapBack(staged: StagedServerUpdate | undefined): void {
    // A disposed server is shutting down, which never swaps back.
    if (!staged || this.disposed) return;
    try {
      staged.swapBack();
    } catch (error) {
      Log.warn(
        `[ServerUpdate] Could not restore the old version: ${getErrorMessage(error)}`
      );
    }
  }

  private async fail(
    operation: ServerUpdateOperation,
    error: unknown
  ): Promise<void> {
    const stage =
      error instanceof StageFailure ? error.stage : this.currentStage();
    const details = error instanceof StageFailure ? error.details : {};
    const message = getErrorMessage(error);
    Log.warn(`[ServerUpdate] ${operation} failed at ${stage}: ${message}`);
    this.discardStaged();
    // Other servers share the install; tell the browsers what is there now.
    await this.options.updateCheck.refresh().catch(() => undefined);
    const versionOnDisk = this.installedVersion();
    this.setState({
      status: SERVER_UPDATE_STATUSES.FAILED,
      operation,
      stage,
      message,
      ...details,
      ...(versionOnDisk ? { versionOnDisk } : {}),
    });
  }

  /** The stage an unexpected error belongs to. */
  private currentStage(): ServerUpdateStage {
    switch (this.state.status) {
      case SERVER_UPDATE_STATUSES.INSTALLING:
        return SERVER_UPDATE_STAGES.INSTALL;
      case SERVER_UPDATE_STATUSES.CHECKING:
        return SERVER_UPDATE_STAGES.CHECK;
      default:
        return SERVER_UPDATE_STAGES.RESTART;
    }
  }

  /** Where an operation starts, before and after a wait. */
  private setStep(
    operation: ServerUpdateOperation,
    ready: boolean,
    version?: string
  ): void {
    this.setState({
      status: ready
        ? SERVER_UPDATE_STATUSES.CHECKING
        : SERVER_UPDATE_STATUSES.INSTALLING,
      operation,
      ...(version ? { version } : {}),
    });
  }

  /** False if the wait was canceled or the server is stopping. */
  private waitForIdle(
    operation: ServerUpdateOperation,
    version: string,
    installed: boolean
  ): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    let runningWorkflows = this.options.countRunningWorkflows();
    if (runningWorkflows === 0) return Promise.resolve(true);
    const timers = this.options.timers ?? { setTimeout, clearTimeout };
    const publish = (): void =>
      this.setState({
        status: SERVER_UPDATE_STATUSES.WAITING,
        operation,
        version,
        installed,
        runningWorkflows,
      });
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      this.endWait = (idle) => {
        this.endWait = undefined;
        timers.clearTimeout(timer);
        resolve(idle);
      };
      const poll = (): void => {
        timer = timers.setTimeout(() => {
          this.staged?.keep();
          const count = this.options.countRunningWorkflows();
          if (count === 0) {
            this.endWait?.(true);
            return;
          }
          if (count !== runningWorkflows) {
            runningWorkflows = count;
            publish();
          }
          poll();
        }, IDLE_POLL_INTERVAL_MS);
        // A wait must not keep a stopping process alive.
        (timer as { unref?: () => void }).unref?.();
      };
      poll();
      publish();
    });
  }

  private setState(state: ServerUpdateState): void {
    this.state = state;
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (error) {
        Log.warn("[ServerUpdate] A state listener failed", error);
      }
    }
  }
}
