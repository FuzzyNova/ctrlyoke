import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import * as fs from "fs/promises";
import { suite, test, setup, teardown } from "mocha";
import {
  HARNESS_IDS,
  HARNESS_QUOTA_SOURCES,
} from "../../types/DashboardConstants";
import type { HarnessQuotaSnapshot } from "../../types/UsageTypes";
import { isHarnessQuotaStale } from "../../types/UsageTypes";
import {
  HARNESS_USAGE_ERROR_CODES,
  HarnessUsageService,
  readStoredHarnessQuotaSnapshots,
} from "../../core/harness/shared/usage/HarnessUsageService";
import type { IHarnessQuotaCollector } from "../../core/harness/shared/usage/IHarnessQuotaCollector";
import { providerSnapshotsPath } from "../../utils/UsagePaths";
import { COPILOT_QUOTA_STATUS_CODES } from "../../core/harness/copilot/CopilotUsageNormalization";

class LiveProvider implements IHarnessQuotaCollector {
  readonly harnessId = HARNESS_IDS.CLAUDE_CLI;

  async refreshUsage(): Promise<HarnessQuotaSnapshot> {
    return {
      harnessId: this.harnessId,
      source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
      fetchedAt: 1_000_000_000_000,
      staleAfterMs: 0,
      windows: [
        {
          id: "five-hour",
          kind: "rolling",
          label: "5 hours",
          isUnlimited: true,
          overage: 3,
          usageAllowedAfterLimit: true,
          resetAt: 1_000_000_200_000,
          unit: "tokens",
          confidence: "exact",
        },
      ],
    };
  }
}

class ThrowingProvider implements IHarnessQuotaCollector {
  readonly harnessId = HARNESS_IDS.CODEX_CLI;

  async refreshUsage(): Promise<HarnessQuotaSnapshot> {
    throw new Error("account details must not escape the service");
  }
}

class CopilotProvider implements IHarnessQuotaCollector {
  readonly harnessId = HARNESS_IDS.COPILOT_CLI;
  failed = false;

  async refreshUsage(): Promise<HarnessQuotaSnapshot> {
    if (this.failed) {
      return {
        harnessId: this.harnessId,
        source: HARNESS_QUOTA_SOURCES.UNAVAILABLE,
        staleAfterMs: 0,
        windows: [],
        errorCode: COPILOT_QUOTA_STATUS_CODES.TIMEOUT,
      };
    }
    return {
      harnessId: this.harnessId,
      source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
      fetchedAt: 2_000_000_000_000,
      staleAfterMs: 300_000,
      windows: [
        {
          id: "copilot:premium_interactions",
          kind: "monthly",
          label: "Premium interactions",
          used: 555,
          limit: 1_500,
          remaining: 945,
          percentUsed: 37,
          resetAt: 2_000_000_100_000,
          unit: "requests",
          confidence: "exact",
        },
      ],
    };
  }
}

class CancellableProvider implements IHarnessQuotaCollector {
  readonly harnessId = HARNESS_IDS.COPILOT_CLI;
  sawSignal: AbortSignal | undefined;
  aborted = false;

  async refreshUsage(signal?: AbortSignal): Promise<HarnessQuotaSnapshot> {
    this.sawSignal = signal;
    await new Promise<void>((resolve) => {
      signal?.addEventListener(
        "abort",
        () => {
          this.aborted = true;
          resolve();
        },
        { once: true }
      );
    });
    return {
      harnessId: this.harnessId,
      source: HARNESS_QUOTA_SOURCES.UNAVAILABLE,
      staleAfterMs: 0,
      windows: [],
      errorCode: COPILOT_QUOTA_STATUS_CODES.PROBE_FAILED,
    };
  }
}

suite("HarnessUsageService", () => {
  let workspaceRoot: string;
  let originalCtrlyokeHome: string | undefined;

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-usage-service-")
    );
    originalCtrlyokeHome = process.env.CTRLYOKE_HOME;
    process.env.CTRLYOKE_HOME = workspaceRoot;
  });

  teardown(async () => {
    await removeTestHome(workspaceRoot);
    if (originalCtrlyokeHome === undefined) {
      delete process.env.CTRLYOKE_HOME;
    } else {
      process.env.CTRLYOKE_HOME = originalCtrlyokeHome;
    }
  });

  test("uses source freshness and known reset times for stale decisions", async () => {
    const service = new HarnessUsageService(
      workspaceRoot,
      [new LiveProvider()],
      undefined,
      undefined,
      () => 1_000
    );

    await service.refreshHarnessUsage(HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual(
      isHarnessQuotaStale(
        service.getHarnessUsage(HARNESS_IDS.CLAUDE_CLI).quota,
        1_000
      ),
      false
    );
    assert.strictEqual(
      isHarnessQuotaStale(
        service.getHarnessUsage(HARNESS_IDS.CLAUDE_CLI).quota,
        1_000_000_000_000 + 5 * 60 * 1000
      ),
      true
    );
  });

  test("keeps a newer pushed quota when an older reading arrives later", async () => {
    const emitted: number[] = [];
    const service = new HarnessUsageService(workspaceRoot, [], undefined, () =>
      emitted.push(emitted.length)
    );
    const live = await new LiveProvider().refreshUsage();
    const newerFetchedAt = (live.fetchedAt ?? 0) + 60_000;

    service.ingestProviderUsage({ ...live, fetchedAt: newerFetchedAt });
    const emittedAfterNewer = emitted.length;
    service.ingestProviderUsage(live);

    assert.strictEqual(
      service.getHarnessUsage(HARNESS_IDS.CLAUDE_CLI).quota.fetchedAt,
      newerFetchedAt
    );
    assert.strictEqual(emitted.length, emittedAfterNewer);
  });

  test("persists and reloads provider-neutral window fields", async () => {
    const filePath = providerSnapshotsPath();
    const service = new HarnessUsageService(
      workspaceRoot,
      [new LiveProvider()],
      undefined,
      undefined,
      () => 1_000
    );

    await service.refreshHarnessUsage(HARNESS_IDS.CLAUDE_CLI);
    await waitForPersistedSnapshot(
      filePath,
      HARNESS_IDS.CLAUDE_CLI,
      1_000_000_000_000
    );

    const reloaded = new HarnessUsageService(workspaceRoot, []);
    await reloaded.initialize();
    assert.deepStrictEqual(
      reloaded.getHarnessUsage(HARNESS_IDS.CLAUDE_CLI).quota.windows[0],
      service.getHarnessUsage(HARNESS_IDS.CLAUDE_CLI).quota.windows[0]
    );
  });

  test("quarantines corrupt provider snapshots using the injected clock", async () => {
    const filePath = providerSnapshotsPath();
    const timestamp = 1_234_567_890;
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, "not-json", "utf8");

    const service = new HarnessUsageService(
      workspaceRoot,
      [],
      undefined,
      undefined,
      () => timestamp
    );
    await service.initialize();

    assert.strictEqual(
      await fs.readFile(`${filePath}.corrupt-${timestamp}.json`, "utf8"),
      "not-json"
    );
    await assert.rejects(fs.access(filePath));
  });

  test("persists and reloads a live Copilot provider snapshot", async () => {
    const filePath = providerSnapshotsPath();
    const provider = new CopilotProvider();
    const service = new HarnessUsageService(
      workspaceRoot,
      [provider],
      undefined,
      undefined,
      () => 1_000
    );

    await service.refreshHarnessUsage(HARNESS_IDS.COPILOT_CLI);
    await waitForPersistedSnapshot(
      filePath,
      HARNESS_IDS.COPILOT_CLI,
      2_000_000_000_000
    );

    const reloaded = new HarnessUsageService(workspaceRoot, []);
    await reloaded.initialize();
    assert.deepStrictEqual(
      reloaded.getHarnessUsage(HARNESS_IDS.COPILOT_CLI).quota,
      service.getHarnessUsage(HARNESS_IDS.COPILOT_CLI).quota
    );
  });

  test("preserves the last live Copilot snapshot while annotating a failed refresh", async () => {
    const provider = new CopilotProvider();
    const service = new HarnessUsageService(
      workspaceRoot,
      [provider],
      undefined,
      undefined,
      () => 1_000
    );

    await service.refreshHarnessUsage(HARNESS_IDS.COPILOT_CLI);
    const successful = service.getHarnessUsage(HARNESS_IDS.COPILOT_CLI).quota;
    provider.failed = true;

    const afterFailure = await service.refreshHarnessUsage(
      HARNESS_IDS.COPILOT_CLI
    );
    assert.deepStrictEqual(afterFailure.quota.windows, successful.windows);
    assert.strictEqual(
      afterFailure.quota.source,
      HARNESS_QUOTA_SOURCES.PROVIDER_LIVE
    );
    assert.strictEqual(
      afterFailure.quota.errorCode,
      COPILOT_QUOTA_STATUS_CODES.TIMEOUT
    );
  });

  test("turns provider failures into safe snapshots without rejecting", async () => {
    const service = new HarnessUsageService(
      workspaceRoot,
      [new ThrowingProvider()],
      undefined,
      undefined,
      () => 1_000
    );

    const snapshot = await service.refreshHarnessUsage(HARNESS_IDS.CODEX_CLI);
    assert.strictEqual(
      snapshot.quota.errorCode,
      HARNESS_USAGE_ERROR_CODES.PROVIDER_REFRESH_FAILED
    );
    assert.strictEqual(
      snapshot.quota.source,
      HARNESS_QUOTA_SOURCES.UNAVAILABLE
    );
    assert.strictEqual(snapshot.quota.message, undefined);
  });

  test("preserves a newer foreign provider snapshot during merge-on-write", async () => {
    const filePath = providerSnapshotsPath();
    const newerFetchedAt = 2_000_000_000_000;
    const service = new HarnessUsageService(
      workspaceRoot,
      [new LiveProvider()],
      undefined,
      undefined,
      () => 1_000
    );
    await service.initialize();

    // Another ctrlyoke host writes a newer snapshot this host never loaded.
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        snapshots: {
          [HARNESS_IDS.CLAUDE_CLI]: {
            harnessId: HARNESS_IDS.CLAUDE_CLI,
            source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
            fetchedAt: newerFetchedAt,
            staleAfterMs: 300_000,
            windows: [],
          },
        },
      }),
      "utf8"
    );

    service.ingestProviderUsage(await new LiveProvider().refreshUsage());

    const persisted = await waitForPersistedSnapshot(filePath);
    assert.strictEqual(
      persisted.snapshots[HARNESS_IDS.CLAUDE_CLI]?.fetchedAt,
      newerFetchedAt
    );
  });

  test("persists a snapshot even while a reader holds the destination open", async () => {
    // The regression this pins: persistence replaced the snapshot file with a
    // bare `fs.rename`, which on Windows is MoveFileEx(REPLACE_EXISTING) and
    // fails EPERM whenever any other handle on the destination disallows the
    // delete. `persistProviderSnapshots` swallows its errors, so the write was
    // simply lost. A reader is not hypothetical — the poll in
    // `waitForPersistedSnapshot` below is one, which is why the sibling test
    // above failed only under a loaded `npm test` and passed in isolation.
    const filePath = providerSnapshotsPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    // Must be a *valid* payload. A malformed one is quarantined on load —
    // renamed out of the way — which removes the destination the write would
    // otherwise have had to replace, and with it the collision under test.
    await fs.writeFile(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        snapshots: {
          [HARNESS_IDS.CLAUDE_CLI]: {
            harnessId: HARNESS_IDS.CLAUDE_CLI,
            source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
            fetchedAt: 500_000_000_000,
            staleAfterMs: 300_000,
            windows: [],
          },
        },
      }),
      "utf8"
    );

    // Held across the persist, then released well inside the retry budget
    // (DEFAULT_RENAME_BUDGET_MS, 500ms) so a correct implementation recovers.
    const reader = await fs.open(filePath, "r");
    const released = new Promise<void>((resolve) =>
      setTimeout(() => void reader.close().then(resolve), 100)
    );

    const service = new HarnessUsageService(
      workspaceRoot,
      [new LiveProvider()],
      undefined,
      undefined,
      () => 1_000
    );
    await service.initialize();
    service.ingestProviderUsage(await new LiveProvider().refreshUsage());
    await released;

    const persisted = await waitForPersistedSnapshot(
      filePath,
      HARNESS_IDS.CLAUDE_CLI,
      1_000_000_000_000
    );
    assert.strictEqual(
      persisted.snapshots[HARNESS_IDS.CLAUDE_CLI]?.fetchedAt,
      1_000_000_000_000,
      "a transient sharing failure must be retried, not dropped"
    );
  });

  test("cancels an in-flight provider probe on disposal", async () => {
    // Providers can own a short-lived subprocess, so host teardown has to be
    // able to cancel one rather than let it outlive the extension.
    const provider = new CancellableProvider();
    const service = new HarnessUsageService(workspaceRoot, [provider]);

    const pending = service.refreshHarnessUsage(HARNESS_IDS.COPILOT_CLI);
    // Wait for the debounce timer to fire so the probe is genuinely in
    // flight. Poll rather than sleep a fixed interval: under `npm test`'s
    // concurrent suites a 150 ms sleep lost the race to the timer.
    const deadline = Date.now() + 10_000;
    while (!provider.sawSignal && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(provider.sawSignal, "the provider must receive an AbortSignal");
    assert.strictEqual(provider.aborted, false);

    service.dispose();
    await pending;
    assert.strictEqual(provider.aborted, true);
  });

  test("stops starting new provider probes once disposed", async () => {
    const provider = new CancellableProvider();
    const service = new HarnessUsageService(workspaceRoot, [provider]);
    service.dispose();

    await service.refreshHarnessUsage(HARNESS_IDS.COPILOT_CLI);
    assert.strictEqual(
      provider.sawSignal,
      undefined,
      "a disposed service must not launch another probe"
    );
  });
});

async function waitForPersistedSnapshot(
  filePath: string,
  harnessId: string = HARNESS_IDS.CLAUDE_CLI,
  fetchedAt: number = 2_000_000_000_000
): Promise<{
  snapshots: Partial<Record<string, HarnessQuotaSnapshot>>;
}> {
  // Persistence goes through withFileLock (LOCK_TIMEOUT_MS = 5000 in
  // FileLockUtils), so the poll budget here must comfortably exceed that
  // worst case rather than just the happy-path write latency.
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as {
        snapshots: Partial<Record<string, HarnessQuotaSnapshot>>;
      };
      if (
        parsed.snapshots[harnessId]?.fetchedAt === fetchedAt &&
        raw.includes('\n  "schemaVersion": 1')
      ) {
        return parsed;
      }
    } catch {
      // The persistence task may still be between its temp write and rename.
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for provider snapshot persistence");
}

async function removeTestHome(home: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await fs.rm(home, { recursive: true, force: true }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 25));
    try {
      await fs.access(home);
    } catch {
      return;
    }
  }
  throw new Error(`Timed out removing test state home: ${home}`);
}

suite("readStoredHarnessQuotaSnapshots", () => {
  test("reads valid snapshots and leaves missing, malformed and newer files untouched", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quota-reader-"));
    const file = path.join(dir, "snapshots.json");
    try {
      assert.deepStrictEqual(await readStoredHarnessQuotaSnapshots(file), {});
      for (const contents of [
        "not json",
        JSON.stringify({ schemaVersion: 9999, snapshots: {} }),
      ]) {
        await fs.writeFile(file, contents);
        assert.deepStrictEqual(await readStoredHarnessQuotaSnapshots(file), {});
        assert.strictEqual(await fs.readFile(file, "utf8"), contents);
      }
      const quota = await new LiveProvider().refreshUsage();
      await fs.writeFile(
        file,
        JSON.stringify({
          schemaVersion: 1,
          snapshots: { [quota.harnessId]: quota },
        })
      );
      const result = await readStoredHarnessQuotaSnapshots(file);
      assert.strictEqual(result[quota.harnessId]?.windows[0].label, "5 hours");
      assert.strictEqual(result[quota.harnessId]?.fetchedAt, quota.fetchedAt);
      assert.deepStrictEqual(await fs.readdir(dir), ["snapshots.json"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
