// Dates shown to buyers and used for renewals. Everything is in UTC, like
// Stripe's billing dates. Pure, so the Enterprise checkout page runs it too.

/** `YYYY-MM-DD` for a moment, in UTC. */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** `2027-12-22` as `December 22, 2027`. */
export function formatLongDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  });
}

/** `December 21, 2026 at 3:04 PM UTC` */
export function formatUtcDateTime(date: Date): string {
  const time = date.toLocaleTimeString("en-US", {
    timeStyle: "short",
    timeZone: "UTC",
  });
  return `${formatLongDate(isoDate(date))} at ${time} UTC`;
}

/**
 * When a yearly subscription bought at `from` is next charged, as `YYYY-MM-DD`.
 * Stripe moves a February 29 anniversary to February 28.
 */
export function nextAnnualCharge(from: Date): string {
  const next = new Date(from);
  next.setUTCFullYear(from.getUTCFullYear() + 1);
  if (next.getUTCMonth() !== from.getUTCMonth()) next.setUTCDate(0);
  return isoDate(next);
}
