import { Log } from "./Log";
import { getErrorMessage } from "./ErrorUtils";

/**
 * Await `operation` with debug-level start/finish lines carrying the elapsed
 * time. A start line with no matching finish line in the session log names the
 * await that never returned, which is the only evidence an intermittent hang
 * leaves behind. Costs one level check per line when debug logging is off.
 */
export async function tracedAwait<T>(
  scope: string,
  label: string,
  operation: () => Promise<T>
): Promise<T> {
  const startedAt = Date.now();
  Log.debug(`[${scope}] ${label}: start`);
  try {
    const result = await operation();
    Log.debug(`[${scope}] ${label}: done in ${Date.now() - startedAt}ms`);
    return result;
  } catch (error) {
    Log.debug(
      `[${scope}] ${label}: failed after ${Date.now() - startedAt}ms: ${getErrorMessage(error)}`
    );
    throw error;
  }
}
