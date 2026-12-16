/**
 * Sets the process time zone through `TZ` and returns a function that puts the
 * original zone back.
 *
 * Restoring an unset `TZ` with `delete process.env.TZ` alone is not enough:
 * on Windows Node keeps the last zone it was given until `TZ` names another
 * one, so a test file that did that left every later file in its shard
 * running in its zone (and `WorkflowScheduler` saw its timers as stale). The
 * restore therefore names the original zone first and only then unsets it.
 */
export function setProcessTimeZone(zone: string): () => void {
  const originalEnv = process.env.TZ;
  const originalZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = zone;
  return () => {
    process.env.TZ = originalEnv ?? originalZone;
    if (originalEnv === undefined) delete process.env.TZ;
  };
}
