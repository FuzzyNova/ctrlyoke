// When an Enterprise subscription next renews. Pure, so it is unit-tested.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The next renewal as `YYYY-MM-DD` if it falls within `windowDays` of `now`,
 * else null. `recorded` is the charge date from the subscription events and wins
 * while it is still ahead. Once it has passed, an event was lost or is late, and
 * only the Keygen expiry (extended by each paid renewal) shows the next one.
 */
export function renewalDateWithin(
  recorded: string | undefined,
  expiry: string | null,
  now: number,
  windowDays: number
): string | null {
  const next = [recorded, expiry]
    .map((date) => (date ? Date.parse(date) : NaN))
    .find((time) => time > now);
  if (next === undefined || next - now > windowDays * DAY_MS) return null;
  return new Date(next).toISOString().slice(0, 10);
}
