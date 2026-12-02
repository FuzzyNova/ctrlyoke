import { configService } from "../config/CtrlYokeConfigService";
import {
  HARNESS_IDS,
  HARNESS_OBSERVED_PERIODS,
  type HarnessId,
} from "../types/DashboardConstants";
import {
  readStoredHarnessQuotaSnapshots,
  observedKey,
} from "../core/harness/shared/usage/HarnessUsageService";
import { summarizeHarnessQuota } from "../core/harness/shared/usage/HarnessUsageSummary";
import { ObservedHarnessUsageStore } from "../core/harness/shared/usage/ObservedHarnessUsageStore";
import { formatCostLabel, formatTokenTotal } from "../utils/TokenFormatting";
import { WORKFLOW_TOKEN_COVERAGE } from "../types/DashboardConstants";
import { assertCliValidateHarnessId } from "./CliValidation";
import { bootstrapCliWorkspace } from "./CliWorkspaceBootstrap";
import type { UsageOptions } from "./UsageCommandDefinitions";

export const CLI_USAGE_JSON_SCHEMA_VERSION = 1;

export async function usageCommand(
  options: UsageOptions,
  io: { writeOut(message: string): void },
  dependencies: {
    bootstrap?: typeof bootstrapCliWorkspace;
    enabled?: () => boolean;
    readQuotas?: typeof readStoredHarnessQuotaSnapshots;
    readBuckets?: (
      root: string
    ) => ReturnType<ObservedHarnessUsageStore["readProjectBuckets"]>;
    now?: () => number;
  } = {}
): Promise<void> {
  if (options.harness) assertCliValidateHarnessId(options.harness);
  const workspace = await (dependencies.bootstrap ?? bootstrapCliWorkspace)(
    options
  );
  const enabled = (
    dependencies.enabled ?? (() => configService.get("usageTracking").enabled)
  )();
  if (!enabled) {
    io.writeOut(
      options.json
        ? JSON.stringify({
            schemaVersion: CLI_USAGE_JSON_SCHEMA_VERSION,
            enabled: false,
          })
        : "Usage tracking is disabled."
    );
    return;
  }
  const now = (dependencies.now ?? Date.now)();
  const [quotas, buckets] = await Promise.all([
    (dependencies.readQuotas ?? readStoredHarnessQuotaSnapshots)(),
    dependencies.readBuckets
      ? dependencies.readBuckets(workspace.workspaceRoot)
      : new ObservedHarnessUsageStore(
          workspace.workspaceRoot
        ).readProjectBuckets(),
  ]);
  const ids: HarnessId[] = options.harness
    ? [options.harness as HarnessId]
    : Object.values(HARNESS_IDS);
  const harnesses = ids.map((id) => {
    const quota = quotas[id]
      ? summarizeHarnessQuota(quotas[id], now)
      : undefined;
    const observed = Object.fromEntries(
      Object.values(HARNESS_OBSERVED_PERIODS).map((period) => [
        period,
        buckets[period][observedKey(period, now)]?.[id] ?? null,
      ])
    );
    return { harness: id, ...(quota && { quota }), observed };
  });
  if (options.json) {
    io.writeOut(
      JSON.stringify({
        schemaVersion: CLI_USAGE_JSON_SCHEMA_VERSION,
        enabled: true,
        harnesses,
      })
    );
    return;
  }
  io.writeOut(
    harnesses
      .map(({ harness, quota, observed }) => {
        const lines: string[] = [harness];
        if (!quota) lines.push("  No stored quota windows.");
        for (const window of quota?.windows ?? []) {
          const details = [
            window.percentUsed === undefined
              ? "usage unknown"
              : `${window.percentUsed}% used`,
          ];
          if (window.remaining !== undefined)
            details.push(
              `${window.remaining}${window.limit === undefined ? "" : `/${window.limit}`} remaining`
            );
          else if (window.limit !== undefined)
            details.push(`limit ${window.limit}`);
          if (window.resetsAt) details.push(`resets ${window.resetsAt}`);
          if (window.stale) details.push("stale");
          lines.push(`  ${window.label}: ${details.join(", ")}`);
        }
        for (const [period, value] of Object.entries(observed)) {
          const tokens = value
            ? formatTokenTotal(
                value.total,
                value.partial
                  ? WORKFLOW_TOKEN_COVERAGE.PARTIAL
                  : WORKFLOW_TOKEN_COVERAGE.COMPLETE
              )
            : "0";
          const cost = value
            ? formatCostLabel(value.costUsd, value.costPartial)
            : "";
          lines.push(
            `  ${period}: ${tokens} tokens${cost ? `, ${cost}` : ", cost unknown"}`
          );
        }
        return lines.join("\n");
      })
      .join("\n\n")
  );
}
