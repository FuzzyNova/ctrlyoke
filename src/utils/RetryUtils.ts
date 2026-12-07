import { getErrorMessage } from "./ErrorUtils";
/**
 * Retry utility for operations that may need multiple attempts with backoff
 *
 * Common use cases:
 * - Waiting for files to be created (CLI log files)
 * - Polling for resources that may not be immediately available
 * - Network requests with transient failures
 */

/**
 * Error class to signal permanent failure (stops retries immediately)
 *
 * Throw this error from your operation to indicate that retrying won't help
 * and the operation should fail immediately.
 *
 * @example
 * ```typescript
 * await retryWithBackoff(async () => {
 *   if (fileExistsButCorrupted()) {
 *     throw new PermanentFailureError("File is corrupted");
 *   }
 *   return checkCondition();
 * });
 * ```
 */
export class PermanentFailureError extends Error {
  readonly originalError: unknown;
  readonly hasOriginalError: boolean;

  constructor(message: string, originalError?: unknown) {
    super(message);
    this.name = "PermanentFailureError";
    this.originalError = originalError;
    this.hasOriginalError = arguments.length > 1;
  }
}

/** Stop retrying and propagate the original error after it reaches the retry loop. */
export function stopRetrying(error: unknown): never {
  const message = getErrorMessage(error);
  throw new PermanentFailureError(message, error);
}

/**
 * Options for retry with backoff
 */
export interface RetryOptions {
  /**
   * Maximum number of attempts (including the initial attempt)
   * @default 60
   */
  maxAttempts?: number;

  /**
   * Delay in milliseconds between retry attempts (after the first attempt)
   * Can be:
   * - A single number: Fixed delay between all retries
   * - An array: Custom delays for each retry. If array is shorter than maxAttempts,
   *   the last delay value is repeated for remaining attempts.
   *
   * Note: First attempt is always immediate (no delay).
   *
   * @default [0, 100, 200, 300, 500, 1000] (total ~10s with maxAttempts=15)
   *
   * @example
   * ```typescript
   * // With maxAttempts=15 and delays=[50, 100, 1000]:
   * // Attempt 1: immediate
   * // Attempt 2: wait 50ms
   * // Attempt 3: wait 100ms
   * // Attempts 4-15: wait 1000ms (last value repeats)
   * ```
   */
  delays?: number | number[];

  /**
   * Optional callback called before each retry attempt
   * Useful for logging or debugging
   *
   * @param attempt - Current attempt number (1-indexed)
   * @param maxAttempts - Total number of attempts
   * @param delay - Delay in ms before this attempt (0 for first attempt)
   */
  onRetry?: (attempt: number, maxAttempts: number, delay: number) => void;

  /**
   * Optional cancellation signal.
   *
   * When aborted, retrying stops and the function returns undefined. Backoff
   * delays are interrupted immediately. The signal is also passed to the
   * operation so callers can cancel any operation-specific async work.
   */
  signal?: AbortSignal;
}

/**
 * Wait `delayMs`, ending early when `signal` aborts. Resolves `true` when the
 * full delay elapsed and `false` when the signal ended it; it never rejects.
 */
export async function waitForRetryDelay(
  delayMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (!signal) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return true;
  }

  if (signal.aborted) {
    return false;
  }

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const finish = (completed: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      signal.removeEventListener("abort", handleAbort);
      resolve(completed);
    };

    const handleAbort = () => finish(false);

    signal.addEventListener("abort", handleAbort, { once: true });
    timeoutHandle = setTimeout(() => finish(true), delayMs);

    // Guard the narrow race between the initial check and listener setup.
    if (signal.aborted) {
      handleAbort();
    }
  });
}

/**
 * Retry an async operation with exponential backoff
 *
 * @param operation - Async function to retry. Should return a truthy value on success, falsy on failure.
 * @param options - Retry configuration options
 * @returns The result from the operation if successful, or undefined if all retries exhausted
 *
 * @remarks
 * **Retry Strategy:**
 * - First attempt is always immediate (no delay)
 * - Subsequent attempts wait according to the delays array
 * - If delays array is shorter than needed, the last delay value repeats
 * - If operation returns truthy value, retries stop and value is returned
 * - If all attempts fail, returns undefined
 *
 * **Use Cases:**
 * - **File creation timing**: Wait for CLI to create log files
 * - **Resource polling**: Wait for resources to become available
 * - **Transient failures**: Retry operations that may fail temporarily
 *
 * @example
 * ```typescript
 * // Wait for a file to be created with custom delays
 * const filePath = await retryWithBackoff(
 *   async () => {
 *     if (fs.existsSync(logPath)) {
 *       return logPath;
 *     }
 *     return null;
 *   },
 *   {
 *     onRetry: (attempt, max, delay) => {
 *       console.log(`Attempt ${attempt}/${max} (delay: ${delay}ms)`);
 *     }
 *   }
 * );
 * ```
 *
 * @example
 * ```typescript
 * // Fixed delay between retries
 * const result = await retryWithBackoff(
 *   async () => checkCondition(),
 *   { maxAttempts: 3, delays: 100 }
 * );
 * ```
 */
export async function retryWithBackoff<T>(
  operation: (signal?: AbortSignal) => Promise<T | null | undefined>,
  options: RetryOptions = {}
): Promise<T | undefined> {
  const {
    maxAttempts = 60,
    delays = [100, 200, 500, 1000, 1500],
    onRetry,
    signal,
  } = options;

  // Normalize delays to array
  // If delays is a number, create array filled with that delay
  const delayArray = Array.isArray(delays)
    ? delays
    : Array(maxAttempts - 1).fill(delays);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) {
      return undefined;
    }

    // First attempt is always immediate (0 delay)
    // Subsequent attempts use delays array, repeating last value if array is too short
    let delay = 0;
    if (attempt > 0 && delayArray.length > 0) {
      const delayIndex = attempt - 1;
      // Use delay at index, or repeat last value if we've exceeded array length
      delay = delayArray[Math.min(delayIndex, delayArray.length - 1)];
    }

    // Wait before retry (skip wait on first attempt)
    if (delay > 0) {
      const delayCompleted = await waitForRetryDelay(delay, signal);
      if (!delayCompleted) {
        return undefined;
      }
    }

    if (signal?.aborted) {
      return undefined;
    }

    // Notify callback (if provided)
    if (onRetry) {
      onRetry(attempt + 1, maxAttempts, delay);
    }

    if (signal?.aborted) {
      return undefined;
    }

    // Execute operation
    try {
      const result = await operation(signal);

      if (signal?.aborted) {
        return undefined;
      }

      // Success - return result
      if (result !== null && result !== undefined) {
        return result;
      }
    } catch (error) {
      if (signal?.aborted) {
        return undefined;
      }

      // Check if this is a permanent failure (stop retrying immediately)
      if (error instanceof PermanentFailureError) {
        if (error.hasOriginalError) {
          throw error.originalError;
        }
        return undefined;
      }
      // Other errors: continue to next retry
      // (Caller can handle errors by catching them in the operation function)
    }
  }

  // All attempts exhausted
  return undefined;
}

/** Details of a failed attempt that {@link retryOnError} is about to retry. */
export interface RetryOnErrorInfo {
  /** 1-indexed attempt that just failed. */
  attempt: number;
  /** The error being retried. */
  error: unknown;
  /** The wait before the next attempt, already clamped to the budget. */
  delayMs: number;
  /** Time since the first attempt started. */
  elapsedMs: number;
  /** Budget left once this wait completes; `Infinity` without a budget. */
  remainingMs: number;
}

export interface RetryOnErrorOptions {
  /**
   * Whether `error` is worth another attempt. Anything else is thrown at once,
   * so a real conflict is never delayed. Defaults to retrying every error.
   */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Maximum attempts, the first included. Defaults to unlimited (bound it with `budgetMs`). */
  maxAttempts?: number;
  /**
   * Wall-clock window for retries, in ms. The first attempt always runs, so
   * `0` means "try once". Retrying stops as soon as the next wait would leave
   * the window; a wait is never allowed to overshoot it.
   */
  budgetMs?: number;
  /** First wait between attempts. @default 0 */
  initialDelayMs?: number;
  /** Multiplier applied to the wait after each retry; `1` is a fixed delay. @default 1 */
  backoffFactor?: number;
  /** Cap on the wait once it has grown. Defaults to no cap. */
  maxDelayMs?: number;
  /** Ends a wait early. A stop throws `abortError()` if given, else the last error. */
  signal?: AbortSignal;
  abortError?: () => Error;
  /** Called before each wait, for logging an operation that is taking a while. */
  onRetry?: (info: RetryOnErrorInfo) => void;
  /**
   * Injectable for tests. `sleep` and `now` go together: faking one without
   * the other either busy-loops for the real budget or never passes the first
   * wait.
   */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  now?: () => number;
}

/**
 * Retry an operation that signals failure by throwing, retrying only the
 * errors `shouldRetry` accepts and giving the caller the real error when it
 * gives up.
 *
 * Unlike {@link retryWithBackoff}, which retries every error and reports
 * exhaustion as `undefined`, this is for callers that act on the error itself:
 * a `EEXIST` that is a genuine collision must surface on the first attempt,
 * and a transient `EPERM` that outlasts the window must still be reported as
 * that `EPERM`. Exhaustion rethrows the last error unchanged.
 */
export async function retryOnError<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOnErrorOptions = {}
): Promise<T> {
  const {
    shouldRetry = () => true,
    maxAttempts = Number.POSITIVE_INFINITY,
    budgetMs = Number.POSITIVE_INFINITY,
    initialDelayMs = 0,
    backoffFactor = 1,
    maxDelayMs = Number.POSITIVE_INFINITY,
    signal,
    abortError,
    onRetry,
    sleep = waitForRetryDelay,
    now = Date.now,
  } = options;
  const startedAt = now();
  let delayMs = initialDelayMs;

  for (let attempt = 1; ; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      if (!shouldRetry(error, attempt) || attempt >= maxAttempts) {
        throw error;
      }
      const elapsedMs = now() - startedAt;
      const waitMs = Math.min(delayMs, budgetMs - elapsedMs);
      if (budgetMs - elapsedMs <= 0) {
        throw error;
      }
      if (signal?.aborted) {
        throw abortError?.() ?? error;
      }
      onRetry?.({
        attempt,
        error,
        delayMs: waitMs,
        elapsedMs,
        remainingMs: budgetMs - elapsedMs - waitMs,
      });
      await sleep(waitMs, signal);
      if (signal?.aborted) {
        throw abortError?.() ?? error;
      }
      delayMs = Math.min(delayMs * backoffFactor, maxDelayMs);
    }
  }
}

export interface PollUntilOptions {
  /** How long to keep probing, in ms. The probe always runs at least once. */
  timeoutMs: number;
  /** Wait between probes, in ms. */
  intervalMs: number;
  /** Ends the poll early, resolving `undefined`. */
  signal?: AbortSignal;
  /** Injectable for tests; see {@link RetryOnErrorOptions.sleep}. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  now?: () => number;
}

/**
 * Probe repeatedly until it returns something truthy or `timeoutMs` passes.
 *
 * For waiting on a condition that is not an error (a file to disappear, a lock
 * to be released). The probe's own exceptions propagate: a probe that throws
 * is a failure, not "not yet". Resolves `undefined` on timeout or abort.
 */
export async function pollUntil<T>(
  probe: () => Promise<T | null | undefined | false>,
  options: PollUntilOptions
): Promise<T | undefined> {
  const { timeoutMs, intervalMs, signal, sleep = waitForRetryDelay } = options;
  const now = options.now ?? Date.now;
  const deadline = now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) return undefined;
    const result = await probe();
    if (result) return result;
    const remainingMs = deadline - now();
    if (remainingMs <= 0) return undefined;
    await sleep(Math.min(intervalMs, remainingMs), signal);
  }
}
