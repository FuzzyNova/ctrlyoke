/**
 * docs/guide/history.md#external-runs and docs/troubleshooting/common-errors.md:
 * a two-step script workflow started with `ctrlyoke run`, mirrored in the
 * dashboard read-only. demo-app's `docs-cli-run` runs only scripts, so it costs
 * nothing; its second step waits two minutes, so it is still streaming when
 * the still is taken.
 */
import { startCliRun, stopCliRun } from "../lib/cliRun.ts";
import {
  loadWorkflow,
  resetPageScroll,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import type { Shot } from "../lib/shot.ts";
import { blur } from "./history.capture.ts";

const WORKFLOW = `${WORKFLOWS_DIR}/docs-cli-run.ctrlyoke.yaml`;
const TIMEOUT_MS = 60_000;
const CLI_STARTUP_MS = 6000;

export const cliRun: Shot = {
  id: "cli-run",
  description:
    "docs/guide/history.md: a ctrlyoke run mirrored read-only in the dashboard",
  stages: [
    {
      workspaceSettings: {
        defaults: { harness: "claude-cli", models: { "claude-cli": "opus" } },
      },
      stills: [
        {
          file: "cli-run-read-only-banner-3200x1500.png",
          viewport: { width: 1600, height: 750 },
          teardown: stopCliRun,
          async setup(page) {
            // The workflow is open when the run starts, as a user would have it.
            await loadWorkflow(page, WORKFLOW);
            startCliRun(WORKFLOW);
            // Build takes four seconds; the run is listed as attachable once it is under way.
            await page.waitForTimeout(CLI_STARTUP_MS);
            // The dashboard doesn't follow a CLI run on its own: pick it from the Running list.
            await page
              .getByRole("button", { name: /^Show workflows: / })
              .click();
            await page
              .getByRole("button", { name: /^docs-cli-run — running/ })
              .first()
              .click({ timeout: TIMEOUT_MS });
            await page
              .getByText("Read-only — workflow is running via ctrlyoke CLI")
              .first()
              .waitFor({ timeout: TIMEOUT_MS });
            // Step 1 has passed and step 2 is streaming.
            await page
              .getByText("1/2 done", { exact: true })
              .waitFor({ timeout: TIMEOUT_MS });
            await blur(page);
            await resetPageScroll(page);
          },
        },
      ],
    },
  ],
};
