/**
 * The hero workflow run to completion on a host replaying `hero` at speed 0,
 * for stills that show a finished six-harness run.
 */
import type { DashboardPage } from "../lib/dashboard.ts";
import { waitForDashboard } from "../lib/dashboard.ts";
import { HERO_STEP_COUNT } from "./hero.beats.ts";
import { loadHeroWorkflow, stepCount } from "./hero.capture.ts";

/** At replay speed 0 the run still takes about a minute: each step plays its events. */
const RUN_TIMEOUT_MS = 5 * 60_000;

/** One run per host, keyed by the host's access token: a capture can start several hosts. */
const runs = new Map<string, Promise<void>>();

function hostKey(page: DashboardPage): string {
  return new URL(page.url()).searchParams.get("token") ?? page.url();
}

/** Loads the hero workflow and clicks Run; resolves once the run has started. */
export async function startHeroRun(page: DashboardPage): Promise<void> {
  await loadHeroWorkflow(page);
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  // "6 steps" shows before the run starts as well as after it ends.
  await stepCount(page)
    .getByText(new RegExp(`^\\d+/${HERO_STEP_COUNT} done$`))
    .waitFor({ timeout: RUN_TIMEOUT_MS });
}

/**
 * Opens the finished hero run, running it first if this host hasn't yet. The
 * host keeps the finished run, so a later still's fresh page opens on it.
 */
export async function openHeroRun(page: DashboardPage): Promise<void> {
  await waitForDashboard(page);
  const key = hostKey(page);
  let run = runs.get(key);
  if (!run) {
    run = (async () => {
      await startHeroRun(page);
      await stepCount(page)
        .getByText(`${HERO_STEP_COUNT} steps`, { exact: true })
        .waitFor({ timeout: RUN_TIMEOUT_MS });
    })();
    runs.set(key, run);
  }
  await run;
  await page.getByRole("button", { name: /^Step 6$/ }).waitFor();
}
