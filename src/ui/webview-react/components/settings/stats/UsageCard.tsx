import {
  HARNESS_IDS,
  HARNESS_QUOTA_SOURCES,
  HARNESS_USAGE_STATUS_CODES,
  HARNESS_USAGE_UNITS,
  WORKFLOW_TOKEN_COVERAGE,
} from "@root/types/DashboardConstants";
import type { HarnessId } from "@root/types/DashboardConstants";
import type { HarnessUsageSnapshot } from "@root/types/UsageTypes";
import {
  formatCostLabel,
  formatCostSourcePhrase,
  formatTokenCount,
  formatTokenTotal,
} from "@root/utils/TokenFormatting";
import {
  STATUS_LINE_USAGE_DIRECTIONS,
  formatUsagePercentForDisplay,
  type UsagePercentDirection,
} from "@root/utils/StatuslineFormat";
import { getUsageBarColorClass } from "@utils/usageBarColor";
import { formatFutureTime, formatRelativeTimeVerbose } from "@utils/time";
import { useUsagePercentDirection } from "@hooks/useUsagePercentDirection";

function isSidecarPending(quota: HarnessUsageSnapshot["quota"]): boolean {
  return (
    quota.source === HARNESS_QUOTA_SOURCES.UNAVAILABLE &&
    quota.errorCode === HARNESS_USAGE_STATUS_CODES.SIDECAR_PENDING
  );
}

function quotaSourceLabel(quota: HarnessUsageSnapshot["quota"]): string {
  if (isSidecarPending(quota)) {
    return "no data yet";
  }
  switch (quota.source) {
    case HARNESS_QUOTA_SOURCES.PROVIDER_LIVE:
      return "live from provider";
    case HARNESS_QUOTA_SOURCES.PROVIDER_LOG:
      return "from provider logs";
    case HARNESS_QUOTA_SOURCES.ENTERPRISE_API:
      return "enterprise API";
    case HARNESS_QUOTA_SOURCES.UNAVAILABLE:
      return "not reported by provider";
  }
}

function formatUpdatedSuffix(fetchedAt: number | undefined): string {
  const relative = formatRelativeTimeVerbose(fetchedAt);
  return relative ? ` · updated ${relative.toLowerCase()}` : "";
}

function quotaSourceDescription(quota: HarnessUsageSnapshot["quota"]): string {
  if (isSidecarPending(quota)) {
    return "This provider reports quota live during a session, not through a standalone check. Run a ctrlyoke step with it and its quota will appear here.";
  }
  switch (quota.source) {
    case HARNESS_QUOTA_SOURCES.PROVIDER_LIVE:
      return "Fetched directly from the provider's API just now.";
    case HARNESS_QUOTA_SOURCES.PROVIDER_LOG:
      return "Read from the provider's local usage log, not a live API call.";
    case HARNESS_QUOTA_SOURCES.ENTERPRISE_API:
      return "Fetched from your organization's enterprise usage API.";
    case HARNESS_QUOTA_SOURCES.UNAVAILABLE:
      return "This provider doesn't expose quota limits here. Only ctrlyoke's own observed token counts below are available.";
  }
}

const SAFE_ERROR_DESCRIPTION =
  "A sanitized status code from the most recent usage refresh or observed-usage read. It does not include the provider's raw error details or describe a workflow error.";

export function UsageCard({
  snapshot,
  harnessId,
  showCostEstimates,
}: {
  snapshot: HarnessUsageSnapshot | undefined;
  harnessId: HarnessId;
  showCostEstimates: boolean;
}) {
  const percentDirection = useUsagePercentDirection();

  if (!snapshot) {
    return (
      <div className="rounded-sm border border-panel-border bg-panel-bg p-2 text-xs text-description-fg">
        <span data-settings-search-ignore>Usage: loading…</span>
        {harnessId === HARNESS_IDS.COPILOT_CLI && (
          <div className="mt-1">
            <a
              className="text-link-fg hover:underline"
              href="https://github.com/settings/copilot"
              target="_blank"
              rel="noreferrer"
            >
              Open GitHub usage dashboard
            </a>
          </div>
        )}
      </div>
    );
  }

  const observed = snapshot.observed;
  // Unlimited windows (e.g. Copilot "Chat"/"Completions") never carry
  // information, so they are not listed.
  const visibleWindows = snapshot.quota.windows.filter(
    (window) => !window.isUnlimited
  );
  return (
    <div className="rounded-sm border border-panel-border bg-panel-bg p-2 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="font-medium text-foreground">Usage</span>
        <span className="min-w-0 text-description-fg">
          Quota source:{" "}
          <span
            className="cursor-help underline decoration-dotted underline-offset-2"
            title={quotaSourceDescription(snapshot.quota)}
          >
            {quotaSourceLabel(snapshot.quota)}
          </span>
          {formatUpdatedSuffix(snapshot.quota.fetchedAt)}
        </span>
      </div>
      {harnessId === HARNESS_IDS.COPILOT_CLI && (
        <div className="space-y-1 text-foreground">
          <div className="text-description-fg">
            Copilot bills in AI credits or premium requests, not raw tokens —
            the estimate below is a list-price equivalent, not your actual
            spend.
          </div>
          <a
            className="text-link-fg hover:underline"
            href="https://github.com/settings/copilot"
            target="_blank"
            rel="noreferrer"
          >
            Open GitHub usage dashboard
          </a>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 text-foreground">
        {(["daily", "weekly", "monthly"] as const).map((period) => (
          <div key={period} className="rounded-sm bg-input-bg px-2 py-1">
            <div className="text-description-fg capitalize">{period}</div>
            <div>
              {formatTokenTotal(
                observed[period]?.total,
                observed[period]?.partial
                  ? WORKFLOW_TOKEN_COVERAGE.PARTIAL
                  : WORKFLOW_TOKEN_COVERAGE.COMPLETE
              ) || "0"}{" "}
              tokens
            </div>
          </div>
        ))}
      </div>
      {showCostEstimates && observed.monthly?.costUsd !== undefined && (
        <div className="text-description-fg">
          Observed token value:{" "}
          {formatCostLabel(
            observed.monthly.costUsd,
            observed.monthly.costPartial === true
          )}{" "}
          {formatCostSourcePhrase(observed.monthly.costSources)}
          {harnessId === HARNESS_IDS.COPILOT_CLI &&
            " — actual AI credit/premium request spend may be lower (e.g. Auto model discounts)."}
        </div>
      )}
      {visibleWindows.length > 0 && (
        <div className="space-y-2">
          {visibleWindows.map((window) => (
            <div key={window.id}>
              <div className="text-description-fg">
                {window.note ? (
                  <span
                    className="cursor-help underline decoration-dotted underline-offset-2"
                    title={window.note}
                  >
                    {window.label}
                  </span>
                ) : (
                  window.label
                )}
                : {formatQuotaDisplay(window, percentDirection)}
                {window.resetAt !== undefined
                  ? ` · resets ${formatFutureTime(window.resetAt)}`
                  : ""}
              </div>
              {window.percentUsed !== undefined && (
                <UsagePercentBar
                  usedPercent={window.percentUsed}
                  direction={percentDirection}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {snapshot.quota.errorCode &&
        snapshot.quota.errorCode !==
          HARNESS_USAGE_STATUS_CODES.SIDECAR_PENDING && (
          <div className="text-description-fg">
            <span
              className="cursor-help underline decoration-dotted underline-offset-2"
              title={SAFE_ERROR_DESCRIPTION}
            >
              Last safe error
            </span>
            : {snapshot.quota.errorCode}
          </div>
        )}
    </div>
  );
}

function UsagePercentBar({
  usedPercent,
  direction,
}: {
  usedPercent: number;
  direction: UsagePercentDirection;
}) {
  const clampedUsedPercent = Math.max(0, Math.min(100, usedPercent));
  const fillPercent =
    direction === STATUS_LINE_USAGE_DIRECTIONS.REMAINING
      ? 100 - clampedUsedPercent
      : clampedUsedPercent;
  return (
    <div className="mt-1 mx-1 h-1.5 rounded-full bg-ctx-bar-track overflow-hidden">
      <div
        className={`h-full rounded-full ${getUsageBarColorClass(
          clampedUsedPercent
        )}`}
        style={{ width: `${fillPercent}%` }}
      />
    </div>
  );
}

function formatQuotaDisplay(
  window: HarnessUsageSnapshot["quota"]["windows"][number],
  percentDirection: UsagePercentDirection
): string {
  if (
    window.unit === HARNESS_USAGE_UNITS.PERCENT &&
    window.percentUsed !== undefined
  ) {
    return `${formatRoundedNumber(
      formatUsagePercentForDisplay(window.percentUsed, percentDirection)
    )}% ${percentDirection}`;
  }

  // The provider's entitlement total, e.g. " / 7000" — shown alongside used
  // or remaining so it's clear what the quota is out of (this changes with
  // subscription tier and can't be inferred from the used/remaining figure alone).
  const totalSuffix =
    window.limit !== undefined
      ? ` / ${formatQuotaValue(window.limit, window.unit)}`
      : "";

  const directedValue =
    percentDirection === STATUS_LINE_USAGE_DIRECTIONS.REMAINING
      ? window.remaining
      : window.used;
  if (directedValue !== undefined) {
    return `${formatQuotaValue(directedValue, window.unit)}${totalSuffix} ${percentDirection} ${quotaUnitLabel(window.unit)}`;
  }

  if (window.percentUsed !== undefined) {
    return `${formatRoundedNumber(
      formatUsagePercentForDisplay(window.percentUsed, percentDirection)
    )}% ${percentDirection}`;
  }

  return `${formatQuotaValue(window.used, window.unit)}${totalSuffix} used ${quotaUnitLabel(
    window.unit
  )}`;
}

function quotaUnitLabel(
  unit: (typeof HARNESS_USAGE_UNITS)[keyof typeof HARNESS_USAGE_UNITS]
): string {
  switch (unit) {
    case HARNESS_USAGE_UNITS.REQUESTS:
      return "requests";
    case HARNESS_USAGE_UNITS.TOKENS:
      return "tokens";
    case HARNESS_USAGE_UNITS.CREDITS:
      return "credits";
    default:
      return "units";
  }
}

function formatQuotaValue(
  value: number | undefined,
  unit: (typeof HARNESS_USAGE_UNITS)[keyof typeof HARNESS_USAGE_UNITS]
): string {
  if (value === undefined) return "—";
  if (unit === HARNESS_USAGE_UNITS.TOKENS) return formatTokenCount(value);
  if (unit === HARNESS_USAGE_UNITS.PERCENT) return formatRoundedNumber(value);
  return String(value);
}

/** Rounds to at most one decimal place, dropping a trailing ".0". */
function formatRoundedNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
