import {
  PROCESS_SIGNALS,
  type ProcessSignal,
} from "../types/DashboardConstants";
import { getErrorMessage } from "../utils/ErrorUtils";

export type ShutdownSignal = Exclude<
  ProcessSignal,
  typeof PROCESS_SIGNALS.KILL
>;

export interface ShutdownSignalSource {
  once(signal: ShutdownSignal, listener: () => void): unknown;
  off(signal: ShutdownSignal, listener: () => void): unknown;
}

export interface ShutdownTimers {
  setTimeout(
    callback: () => void,
    delayMs: number
  ): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

export interface TwoStageShutdownOptions {
  signals: ShutdownSignalSource;
  signalNames: readonly ShutdownSignal[];
  exit: (code: number) => void;
  timers: ShutdownTimers;
  isInteractive: boolean;
  countRunningWorkflows: () => number;
  dispose: () => void | Promise<void>;
  deadlineMs: number;
  confirmationMessage: (count: number) => string;
  shutdownMessage: (count: number) => string;
  forceMessage: string;
  timeoutMessage: () => string;
  onMessage: (message: string) => void;
  exitCodeForSignal: (signal: ShutdownSignal) => number;
  successExitCode: number;
  timeoutExitCode: number;
  /** Defaults to true. Set false when another completion path owns success exit. */
  exitOnSuccess?: boolean;
  onShutdownStarted?: () => void;
}

/**
 * Something else to do once `dispose` has ended, in place of exiting, such as
 * replacing the process. The signals stay armed: the first one calls it off, so
 * the shutdown ends in an ordinary exit, and a second forces the exit.
 */
export interface ShutdownHandoff {
  /** Replaces `shutdownMessage`. */
  message: string;
  /** Printed when a signal calls the handoff off. */
  calledOffMessage: string;
  /** Replaces `timeoutMessage`. */
  timeoutMessage: string;
  /** Runs before a second signal forces the exit. Must be synchronous. */
  onForcedExit(): void;
  /**
   * Runs when `dispose` has finished, failed, or missed its deadline, also when
   * the handoff has been called off by then. Resolves the exit code, or
   * nothing to exit as the shutdown itself would have.
   *
   * `releaseSignals` puts the signals back to their default action, so one
   * arriving later ends the process at once. It returns false, releasing
   * nothing, if a signal has already called the handoff off.
   */
  complete(releaseSignals: () => boolean): Promise<number | undefined>;
}

/**
 * Starts the shutdown, as a signal would. False if it had already started, and
 * then `handoff` is ignored.
 */
export type BeginShutdown = (handoff?: ShutdownHandoff) => boolean;

const DEFAULT_TIMERS: ShutdownTimers = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
};

export function installTwoStageShutdown(
  options: TwoStageShutdownOptions
): BeginShutdown {
  let shuttingDown = false;
  let exitRequested = false;
  let confirmationTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let activeListeners: Array<() => void> = [];
  let handoff: ShutdownHandoff | undefined;
  let completing = false;
  let calledOff = false;

  const removeListeners = (): void => {
    for (let index = 0; index < activeListeners.length; index += 1) {
      options.signals.off(options.signalNames[index], activeListeners[index]);
    }
    activeListeners = [];
  };

  const requestExit = (code: number): void => {
    if (exitRequested) return;
    exitRequested = true;
    removeListeners();
    if (confirmationTimer !== undefined) {
      options.timers.clearTimeout(confirmationTimer);
      confirmationTimer = undefined;
    }
    if (deadlineTimer !== undefined) {
      options.timers.clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
    }
    options.exit(code);
  };

  const armListeners = (): void => {
    activeListeners = options.signalNames.map((signal) => {
      const listener = (): void => handleSignal(signal);
      options.signals.once(signal, listener);
      return listener;
    });
  };

  const clearDeadline = (): void => {
    if (deadlineTimer === undefined) return;
    options.timers.clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
  };

  /** Exit, or let the handoff take over. Only the first caller does either. */
  const finish = (code: number): void => {
    if (!handoff) {
      requestExit(code);
      return;
    }
    if (completing || exitRequested) return;
    completing = true;
    clearDeadline();
    void handoff
      .complete(() => {
        if (exitRequested || calledOff) return false;
        removeListeners();
        return true;
      })
      .then((handoffCode) => requestExit(handoffCode ?? code))
      .catch((error: unknown) => {
        options.onMessage(`Shutdown failed: ${getErrorMessage(error)}`);
        requestExit(options.timeoutExitCode);
      });
  };

  const beginShutdown = (next?: ShutdownHandoff): boolean => {
    if (shuttingDown || exitRequested) return false;
    handoff = next;
    removeListeners();
    shuttingDown = true;
    options.onShutdownStarted?.();
    if (confirmationTimer !== undefined) {
      options.timers.clearTimeout(confirmationTimer);
      confirmationTimer = undefined;
    }
    const count = options.countRunningWorkflows();
    options.onMessage(handoff?.message ?? options.shutdownMessage(count));
    armListeners();
    deadlineTimer = options.timers.setTimeout(() => {
      if (!exitRequested) {
        options.onMessage(
          handoff && !calledOff
            ? handoff.timeoutMessage
            : options.timeoutMessage()
        );
        finish(options.timeoutExitCode);
      }
    }, options.deadlineMs);

    void Promise.resolve()
      .then(() => options.dispose())
      .then(() => {
        if (options.exitOnSuccess !== false) {
          finish(options.successExitCode);
        }
      })
      .catch((error: unknown) => {
        options.onMessage(`Shutdown failed: ${getErrorMessage(error)}`);
        finish(options.timeoutExitCode);
      });
    return true;
  };

  function handleSignal(signal: ShutdownSignal): void {
    removeListeners();
    if (shuttingDown) {
      // The first signal of a handoff is the first request to stop.
      if (handoff && !calledOff) {
        calledOff = true;
        options.onMessage(handoff.calledOffMessage);
        armListeners();
        return;
      }
      options.onMessage(options.forceMessage);
      try {
        handoff?.onForcedExit();
      } catch (error) {
        options.onMessage(`Cleanup failed: ${getErrorMessage(error)}`);
      }
      requestExit(options.exitCodeForSignal(signal));
      return;
    }

    const count = options.countRunningWorkflows();
    if (
      signal === PROCESS_SIGNALS.INTERRUPT &&
      options.isInteractive &&
      count > 0
    ) {
      const withinConfirmation = confirmationTimer !== undefined;
      if (confirmationTimer !== undefined) {
        options.timers.clearTimeout(confirmationTimer);
        confirmationTimer = undefined;
      }
      if (!withinConfirmation) {
        options.onMessage(options.confirmationMessage(count));
        confirmationTimer = options.timers.setTimeout(() => {
          confirmationTimer = undefined;
        }, 3000);
        armListeners();
        return;
      }
    }
    beginShutdown();
  }

  armListeners();
  return beginShutdown;
}

export { DEFAULT_TIMERS as defaultShutdownTimers };
