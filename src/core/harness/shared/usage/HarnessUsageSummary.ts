import type {
  HarnessQuotaSnapshot,
  HarnessUsageWindow,
} from "../../../../types/UsageTypes";
import {
  isHarnessQuotaStale,
  isHarnessUsageWindowStale,
} from "../../../../types/UsageTypes";

export interface HarnessUsageSummary {
  windows: Array<
    Pick<
      HarnessUsageWindow,
      | "label"
      | "percentUsed"
      | "used"
      | "remaining"
      | "limit"
      | "unit"
      | "windowMinutes"
    > & { resetsAt?: string; stale: boolean }
  >;
  fetchedAt: string;
  stale: boolean;
  source: HarnessQuotaSnapshot["source"];
}

export function summarizeHarnessQuota(
  quota: HarnessQuotaSnapshot,
  now: number
): HarnessUsageSummary | undefined {
  if (quota.fetchedAt === undefined || quota.windows.length === 0)
    return undefined;
  return {
    windows: quota.windows.map((window) => ({
      label: window.label,
      ...(window.percentUsed !== undefined && {
        percentUsed: window.percentUsed,
      }),
      ...(window.used !== undefined && { used: window.used }),
      ...(window.remaining !== undefined && { remaining: window.remaining }),
      ...(window.limit !== undefined && { limit: window.limit }),
      unit: window.unit,
      ...(window.resetAt !== undefined && {
        resetsAt: new Date(window.resetAt).toISOString(),
      }),
      ...(window.windowMinutes !== undefined && {
        windowMinutes: window.windowMinutes,
      }),
      stale: isHarnessUsageWindowStale(quota, window, now),
    })),
    fetchedAt: new Date(quota.fetchedAt).toISOString(),
    stale: isHarnessQuotaStale(quota, now),
    source: quota.source,
  };
}
