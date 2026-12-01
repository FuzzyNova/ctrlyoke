import * as assert from "assert";
import { suite, test } from "mocha";
import { summarizeHarnessQuota } from "../../core/harness/shared/usage/HarnessUsageSummary";
import {
  HARNESS_IDS,
  HARNESS_QUOTA_SOURCES,
} from "../../types/DashboardConstants";
import type { HarnessQuotaSnapshot } from "../../types/UsageTypes";

suite("HarnessUsageSummary", () => {
  const quota: HarnessQuotaSnapshot = {
    harnessId: HARNESS_IDS.CLAUDE_CLI,
    source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
    fetchedAt: 1000,
    staleAfterMs: 1000,
    windows: [
      {
        id: "a",
        kind: "rolling",
        label: "Window",
        unit: "tokens",
        confidence: "exact",
        used: 0,
        resetAt: 1500,
      },
    ],
  };
  test("converts timestamps and marks a reset window independently", () => {
    assert.deepStrictEqual(summarizeHarnessQuota(quota, 1500), {
      source: quota.source,
      fetchedAt: new Date(1000).toISOString(),
      stale: false,
      windows: [
        {
          label: "Window",
          used: 0,
          unit: "tokens",
          resetsAt: new Date(1500).toISOString(),
          stale: true,
        },
      ],
    });
  });
  test("marks aged quotas and windows stale", () => {
    const result = summarizeHarnessQuota(quota, 2000);
    assert.strictEqual(result?.stale, true);
    assert.strictEqual(result?.windows[0].stale, true);
  });
  test("omits never fetched and empty quotas", () => {
    assert.strictEqual(
      summarizeHarnessQuota({ ...quota, fetchedAt: undefined }, 0),
      undefined
    );
    assert.strictEqual(
      summarizeHarnessQuota({ ...quota, windows: [] }, 0),
      undefined
    );
  });
});
