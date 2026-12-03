import { Log } from "./Log";
import { getErrorMessage } from "./ErrorUtils";

/**
 * How long an await may stay pending before it is reported at warn level. Well
 * under the 30 s test timeout, so a hung test's session log names the await
 * even though the debug lines below are filtered out at the default level.
 */
export const TRACED_AWAIT_STALL_MS = 10_000;

/**
 * Await `operation` with debug-level start/finish lines carrying the elapsed
 * time. A start line with no matching finish line in the session log names the
 * await that never returned, which is the only evidence an intermittent hang
 * leaves behind. Debug lines are dropped at the default log level, so an await
 * still pending after `stallMs` also logs one warn line (and another when it
 * finally settles); an await that settles in time costs only the debug lines.
 */
export async function tracedAwait<T>(
  scope: string,
  label: string,
  operation: () => Promise<T>,
  stallMs: number = TRACED_AWAIT_STALL_MS
): Promise<T> {
  const startedAt = Date.now();
  let stalled = false;
  const stallTimer = setTimeout(() => {
    stalled = true;
    Log.warn(`[${scope}] ${label}: still pending after ${stallMs}ms`);
  }, stallMs);
  // Never keep the process alive just to report a stall.
  stallTimer.unref();
  Log.debug(`[${scope}] ${label}: start`);
  try {
    const result = await operation();
    Log.debug(`[${scope}] ${label}: done in ${Date.now() - startedAt}ms`);
    if (stalled) {
      Log.warn(
        `[${scope}] ${label}: settled after ${Date.now() - startedAt}ms`
      );
    }
    return result;
  } catch (error) {
    Log.debug(
      `[${scope}] ${label}: failed after ${Date.now() - startedAt}ms: ${getErrorMessage(error)}`
    );
    throw error;
  } finally {
    clearTimeout(stallTimer);
  }
}
