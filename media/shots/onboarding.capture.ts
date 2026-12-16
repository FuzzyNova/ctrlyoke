/**
 * Group 5 of the retake pass: the two first-run stills in
 * docs/guide/installation.md, both shown as panel shots (400 CSS px at 2×,
 * like properties-tabs).
 *
 * - The "No CLI coding agent is available" panel, on a host with every
 *   harness CLI hidden from PATH. It lists each harness's install command for
 *   the capturing OS, so shoot it on Windows, as the doc's alt text says.
 * - The "Initialize ctrlyoke here?" prompt, in a fresh folder with no
 *   `.ctrlyoke/` (demo-app has one).
 */
import { waitForDashboard } from "../lib/dashboard.ts";
import type { Shot } from "../lib/shot.ts";

const PANEL = { width: 400, height: 800 };

export const onboarding: Shot = {
  id: "onboarding",
  description: "#13 missing-harness panel and Initialize prompt (docs)",
  stages: [
    {
      host: { noHarnesses: true },
      stills: [
        {
          file: "harness-preflight-missing-800x1600.png",
          viewport: PANEL,
          async setup(page) {
            await waitForDashboard(page);
            await page.getByText("No CLI coding agent is available").waitFor();
          },
        },
      ],
    },
    {
      host: { uninitialized: true },
      stills: [
        {
          file: "initialize-prompt-800x1600.png",
          viewport: PANEL,
          async setup(page) {
            await page
              .getByRole("button", { name: "Initialize ctrlyoke" })
              .waitFor({ timeout: 30_000 });
          },
        },
      ],
    },
  ],
};
