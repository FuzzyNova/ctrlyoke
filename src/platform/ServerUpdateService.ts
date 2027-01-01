/**
 * Updates `ctrlyoke server` and restarts it into the new version: preflight,
 * install, smoke test, announce, and replace the process. Nothing here stops
 * the server until the new version has passed its checks.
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
  "version" | "output" | "repairCommand"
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
    this.setState({ status: SERVER_UPDATE_STATUSES.IDLE });
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.endWait?.(false);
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
    let installed = !updating;

    for (;;) {
      if (whenIdle) {
        if (!(await this.waitForIdle(operation, target, installed))) return;
        this.setStep(operation, installed, target);
      }
      // Read again: a wait can be long, and another server shares the install.
      const { evaluation } = await this.readUpdateCheck();
      if (this.disposed) return;
      if (evaluation.status === UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING) {
        target = evaluation.installedVersion;
        installed = true;
      } else if (!installed) {
        if (evaluation.status !== UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE) {
          throw new StageFailure(
            SERVER_UPDATE_STAGES.PREFLIGHT,
            SERVER_UPDATE_MESSAGES.NO_UPDATE
          );
        }
        target = evaluation.latestVersion;
        await this.install(operation, target, oldVersion);
        installed = true;
        // Browsers learn it is installed even if the restart has to wait.
        await this.options.updateCheck.refresh();
      }
      if (this.disposed) return;

      await this.verify(operation, target, oldVersion);
      if (this.disposed) return;
      const announce = await this.prepareRestart(target);
      if (this.disposed) return;
      // Nothing below awaits before the replacer refuses new work, so no run
      // can start between this count and the shutdown.
      if (whenIdle && this.options.countRunningWorkflows() > 0) continue;
      return this.restart(operation, target, oldVersion, announce);
    }
  }

  private async readUpdateCheck() {
    await this.options.updateCheck.refresh();
    return this.options.updateCheck.getStatusMessage();
  }

  private async install(
    operation: ServerUpdateOperation,
    version: string,
    oldVersion: string
  ): Promise<void> {
    this.setStep(operation, false, version);
    const preflight = await this.preflight();
    if (!preflight.possible) {
      throw new StageFailure(SERVER_UPDATE_STAGES.PREFLIGHT, preflight.reason, {
        version,
        repairCommand: formatInstallCommand(version),
      });
    }
    if (this.disposed) return;
    const result = await (this.options.install ?? installServerUpdate)(
      preflight.npmPath,
      version,
      preflight.packageRoot
    );
    if (!result.ok) {
      throw new StageFailure(
        SERVER_UPDATE_STAGES.INSTALL,
        SERVER_UPDATE_MESSAGES.INSTALL_FAILED,
        {
          version,
          output: result.output,
          repairCommand: formatInstallCommand(oldVersion),
        }
      );
    }
  }

  /** The smoke test of the installed version, then the final check. */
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
    const smoke = await (this.options.smokeTest ?? smokeTestServerUpdate)(
      this.options.packageRoot,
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
          repairCommand: formatInstallCommand(oldVersion),
        }
      );
    }
    const problem = this.options.replacer.check();
    if (problem) {
      throw new StageFailure(SERVER_UPDATE_STAGES.RESTART, problem, {
        version,
        repairCommand: formatInstallCommand(version),
      });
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

  private async restart(
    operation: ServerUpdateOperation,
    version: string,
    oldVersion: string,
    announce: () => void
  ): Promise<void> {
    this.options.replacer.print(
      `Restarting ctrlyoke ${oldVersion} as ${version}. If the new version doesn't start, reinstall the old one with:\n  ${formatInstallCommand(oldVersion)}`
    );
    this.setState({
      status: SERVER_UPDATE_STATUSES.RESTARTING,
      operation,
      version,
    });
    announce();
    const result = await this.options.replacer.replace();
    switch (result.status) {
      // Only a test's stand-in returns from a replacement.
      case PROCESS_REPLACEMENT_STATUSES.REPLACED:
        return;
      case PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED:
        throw new StageFailure(SERVER_UPDATE_STAGES.RESTART, result.reason, {
          version,
          repairCommand: formatInstallCommand(version),
        });
      case PROCESS_REPLACEMENT_STATUSES.NOT_SUPPORTED:
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          SERVER_UPDATE_MESSAGES.RESTART_UNSUPPORTED,
          { version }
        );
      case PROCESS_REPLACEMENT_STATUSES.STOPPED:
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          SERVER_UPDATE_MESSAGES.STOPPED,
          { version }
        );
      case PROCESS_REPLACEMENT_STATUSES.SHUTTING_DOWN:
        throw new StageFailure(
          SERVER_UPDATE_STAGES.RESTART,
          SERVER_UPDATE_MESSAGES.NOT_REPLACED,
          { version }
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
    // A failed install may have changed files; tell the browsers what is there.
    await this.options.updateCheck.refresh().catch(() => undefined);
    const versionOnDisk = (
      this.options.installedVersion ?? readInstalledVersion
    )(this.options.packageRoot);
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
    installed: boolean,
    version?: string
  ): void {
    this.setState({
      status: installed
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
