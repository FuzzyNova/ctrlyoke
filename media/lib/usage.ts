import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { findSourceProject, projectKey } from "./history.ts";
import { DEMO_APP_DIR, FIXTURES_DIR, HOME_DIR } from "./paths.ts";

/**
 * The usage the Stats & Usage page shows: the account's last provider quota
 * reading (~/.ctrlyoke/usage/provider-snapshots.json) and demo-app's observed
 * and lifetime token totals (the project's .usage/ folder). Copied from this
 * machine by `snapshot-usage`, and installed with every timestamp moved up to
 * the capture, so "updated just now", the reset countdowns and the daily and
 * weekly totals read the same on every retake.
 */
const USAGE_FIXTURE_DIR = path.join(FIXTURES_DIR, "usage");
const PROVIDER_SNAPSHOTS = "provider-snapshots.json";
const OBSERVED_USAGE = "observed-usage.json";
const LIFETIME_STATS = "lifetime-stats.json";
const PROJECT_USAGE_DIR = ".usage";

/**
 * The harnesses whose quota cards the docs show, and how long before the
 * capture each reading was taken.
 */
const READING_AGE_MS: Record<string, number> = {
  "copilot-cli": 20_000,
  "claude-cli": 15 * 60_000,
};

const DAY_MS = 24 * 60 * 60_000;

interface ProviderSnapshot {
  fetchedAt?: number;
  errorCode?: string;
  windows?: { resetAt?: number }[];
}

interface ProviderSnapshotsFile {
  schemaVersion: number;
  snapshots: Record<string, ProviderSnapshot>;
}

/** One harness's tokens in a period; numbers add up, the rest is merged. */
type Tokens = Record<string, number | boolean | string[]>;
type Bucket = Record<string, Tokens>;

interface ObservedUsageFile {
  updatedAt?: number;
  runs: Record<
    string,
    { updatedAt?: number; byLocalDay: Record<string, Bucket> }
  >;
  buckets: Record<"daily" | "weekly" | "monthly", Record<string, Bucket>>;
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Usage files hold token counts, not paths; refuse one that says otherwise. */
function assertNoPersonalPaths(file: string): void {
  const text = readFileSync(file, "utf8").toLowerCase();
  const home = os.homedir().toLowerCase();
  for (const form of [
    home,
    home.replaceAll("\\", "/"),
    home.replaceAll("\\", "\\\\"),
  ]) {
    if (text.includes(form)) throw new Error(`${file} contains a home path`);
  }
}

/**
 * Replaces fixtures/usage/ with this machine's provider readings (only the
 * harnesses in READING_AGE_MS, without error codes) and demo-app's usage files.
 */
export function snapshotUsage(source?: string): void {
  const providers = readJson<ProviderSnapshotsFile>(
    path.join(os.homedir(), ".ctrlyoke", "usage", PROVIDER_SNAPSHOTS)
  );
  const kept: Record<string, ProviderSnapshot> = {};
  for (const harnessId of Object.keys(READING_AGE_MS)) {
    const snapshot = providers.snapshots[harnessId];
    if (!snapshot) throw new Error(`no ${harnessId} quota reading to copy`);
    const { errorCode: _dropped, ...reading } = snapshot;
    kept[harnessId] = reading;
  }
  writeJson(path.join(USAGE_FIXTURE_DIR, PROVIDER_SNAPSHOTS), {
    ...providers,
    snapshots: kept,
  });

  const project = path.join(findSourceProject(source), PROJECT_USAGE_DIR);
  for (const name of [OBSERVED_USAGE, LIFETIME_STATS]) {
    const from = path.join(project, name);
    assertNoPersonalPaths(from);
    copyFileSync(from, path.join(USAGE_FIXTURE_DIR, name));
  }
  console.log(
    `copied the quota readings and ${project} to ${USAGE_FIXTURE_DIR}`
  );
}

/** A local calendar day as observed-usage keys it. */
function localDay(time: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
}

function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return localDay(new Date(year, month - 1, date + days));
}

function wholeDaysBetween(from: string, to: string): number {
  const [a, b] = [from, to].map((day) => {
    const [year, month, date] = day.split("-").map(Number);
    return Date.UTC(year, month - 1, date);
  });
  return Math.round((b - a) / DAY_MS);
}

/** Moves the readings so each was taken READING_AGE_MS before `now`. */
function seedProviderSnapshots(now: number): void {
  const file = readJson<ProviderSnapshotsFile>(
    path.join(USAGE_FIXTURE_DIR, PROVIDER_SNAPSHOTS)
  );
  for (const [harnessId, snapshot] of Object.entries(file.snapshots)) {
    if (snapshot.fetchedAt === undefined) continue;
    const delta = now - (READING_AGE_MS[harnessId] ?? 0) - snapshot.fetchedAt;
    snapshot.fetchedAt += delta;
    for (const window of snapshot.windows ?? []) {
      if (window.resetAt !== undefined) window.resetAt += delta;
    }
  }
  writeJson(
    path.join(HOME_DIR, ".ctrlyoke", "usage", PROVIDER_SNAPSHOTS),
    file
  );
}

function addTokens(into: Tokens | undefined, from: Tokens): Tokens {
  const sum: Tokens = { ...into };
  for (const [key, value] of Object.entries(from)) {
    const current = sum[key];
    if (typeof value === "number") {
      sum[key] = (typeof current === "number" ? current : 0) + value;
    } else if (typeof value === "boolean") {
      sum[key] = current === true || value;
    } else {
      sum[key] = [...new Set([...((current as string[]) ?? []), ...value])];
    }
  }
  return sum;
}

function mondayOf(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const weekday = new Date(year, month - 1, date).getDay();
  return shiftDay(day, -((weekday + 6) % 7));
}

function localMidnight(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date).getTime();
}

/**
 * The daily, weekly (from Monday) and monthly totals the cards show, as
 * ObservedHarnessUsageStore keeps them: the user-scoped dashboard reads the
 * stored buckets and doesn't rebuild them from the runs.
 */
function bucketsFromRuns(
  file: ObservedUsageFile
): ObservedUsageFile["buckets"] {
  const buckets: ObservedUsageFile["buckets"] = {
    daily: {},
    weekly: {},
    monthly: {},
  };
  for (const run of Object.values(file.runs)) {
    for (const [day, harnesses] of Object.entries(run.byLocalDay)) {
      const periods = [
        ["daily", day],
        ["weekly", mondayOf(day)],
        ["monthly", `${day.slice(0, 8)}01`],
      ] as const;
      for (const [period, key] of periods) {
        const bucket = (buckets[period][key] ??= {});
        for (const [harnessId, tokens] of Object.entries(harnesses)) {
          const { since: _since, ...values } = tokens;
          bucket[harnessId] = {
            ...addTokens(bucket[harnessId], values),
            since: localMidnight(key),
          };
        }
      }
    }
  }
  return buckets;
}

/** Moves every recorded day forward so the latest one is today. */
function seedObservedUsage(target: string, now: number): number {
  const file = readJson<ObservedUsageFile>(
    path.join(USAGE_FIXTURE_DIR, OBSERVED_USAGE)
  );
  const days = Object.values(file.runs).flatMap((run) =>
    Object.keys(run.byLocalDay)
  );
  const latest = days.sort().at(-1);
  const shift = latest ? wholeDaysBetween(latest, localDay(new Date(now))) : 0;
  for (const run of Object.values(file.runs)) {
    run.byLocalDay = Object.fromEntries(
      Object.entries(run.byLocalDay).map(([day, totals]) => [
        shiftDay(day, shift),
        totals,
      ])
    );
    if (run.updatedAt !== undefined) run.updatedAt += shift * DAY_MS;
  }
  if (file.updatedAt !== undefined) file.updatedAt += shift * DAY_MS;
  file.buckets = bucketsFromRuns(file);
  writeJson(path.join(target, OBSERVED_USAGE), file);
  return shift;
}

/**
 * Installs the usage fixture into the capture home. Runs after the home is
 * reset and before the host starts. The readings survive because the home
 * fixture turns off refreshing them from the providers
 * (`usageTracking.providerRefreshEnabled`): it has no sign-ins, and a failed
 * refresh marks the card with an error.
 */
export function seedUsage(now = Date.now()): void {
  if (!existsSync(path.join(USAGE_FIXTURE_DIR, PROVIDER_SNAPSHOTS))) {
    throw new Error(
      `no usage fixture at ${USAGE_FIXTURE_DIR}. Run \`npm run media -- snapshot-usage\`.`
    );
  }
  seedProviderSnapshots(now);
  const target = path.join(
    HOME_DIR,
    ".ctrlyoke",
    "projects",
    projectKey(DEMO_APP_DIR),
    PROJECT_USAGE_DIR
  );
  const shift = seedObservedUsage(target, now);
  const lifetime = readJson<{ updatedAt?: number }>(
    path.join(USAGE_FIXTURE_DIR, LIFETIME_STATS)
  );
  if (lifetime.updatedAt !== undefined) lifetime.updatedAt += shift * DAY_MS;
  writeJson(path.join(target, LIFETIME_STATS), lifetime);
}
