/**
 * Shot list #13: the VS Code walkthrough's step images, in all four themes.
 *
 * `walkthrough-verify-harness` is two halves of the hosted dashboard. Left:
 * the "No CLI coding agent is available" panel on a host with every harness
 * CLI hidden. Right: the harness picker with detected harnesses. Each half is
 * the dashboard at 600×690 CSS px, captured at 2×.
 *
 * `walkthrough-open-panel` and `walkthrough-create-workflow` show VS Code
 * itself (lib/workbench.ts): a 1200×750 window at 2×, with the ctrlyoke view
 * moved to the primary side bar so its icon shows in the activity bar, and
 * the side bar widened until the dashboard takes its wide layout.
 */
import type { Frame } from "playwright";
import {
  openWorkflowProperties,
  waitForDashboard,
  waitForStableBox,
} from "../lib/dashboard.ts";
import { findRunFixture } from "../lib/runs.ts";
import type { Composite, Shot, Still, WorkbenchStill } from "../lib/shot.ts";
import { THEME_NAMES, type ThemeName } from "../lib/themes.ts";
import type { Workbench } from "../lib/workbench.ts";
import { HERO_WORKFLOW, stepCount } from "./hero.capture.ts";
import { HERO_STEP_COUNT } from "./hero.beats.ts";
import { blur } from "./history.capture.ts";

const HALF = { width: 600, height: 690 };
/** 2400×1500 at 2×, the size package.json's walkthrough images have. */
const WINDOW = { width: 1200, height: 750 };
/** At replay speed 0 the run still takes about a minute: each step plays its events. */
const RUN_TIMEOUT_MS = 5 * 60_000;

const hero = findRunFixture("hero");

const leftPart = (theme: ThemeName): string =>
  `verify-harness-left-${theme}.png`;
const rightPart = (theme: ThemeName): string =>
  `verify-harness-right-${theme}.png`;

function noHarnessPanel(theme: ThemeName): Still {
  return {
    file: leftPart(theme),
    viewport: HALF,
    theme,
    part: true,
    async setup(page) {
      await waitForDashboard(page);
      await page.getByText("No CLI coding agent is available").waitFor();
    },
  };
}

function harnessPicker(theme: ThemeName): Still {
  return {
    file: rightPart(theme),
    viewport: HALF,
    theme,
    part: true,
    async setup(page) {
      await waitForDashboard(page);
      await openWorkflowProperties(page, "Harness");
      await page.locator("#settings-harness").click();
    },
  };
}

function combined(theme: ThemeName): Composite {
  return {
    file: `walkthrough-verify-harness-${theme}-2400x1380.png`,
    parts: [leftPart(theme), rightPart(theme)],
  };
}

export const walkthroughVerifyHarness: Shot = {
  id: "walkthrough-verify-harness",
  description: "#13b walkthrough verifyHarness step, four themes",
  stages: [
    { host: { noHarnesses: true }, stills: THEME_NAMES.map(noHarnessPanel) },
    { stills: THEME_NAMES.map(harnessPicker) },
  ],
  composites: THEME_NAMES.map(combined),
  // Ships in the VSIX, so it gets the same palette compression as the other
  // walkthrough stills.
  quantize: true,
};

/**
 * Puts the dashboard where the walkthrough shows it: the ctrlyoke view in the
 * primary side bar (its icon in the activity bar at the frame's left edge),
 * as wide as the editor area allows, with no editors, panel or secondary side
 * bar beside it. Returns the dashboard's frame.
 */
export async function arrangeWideDashboard(
  workbench: Workbench
): Promise<Frame> {
  await workbench.dismissNotifications();
  await workbench.moveView("ctrlyoke", "New Side Bar Entry");
  await workbench.setPartVisible("auxiliarybar", false);
  await workbench.setPartVisible("panel", false);
  await workbench.resizeSideBar(WINDOW.width);
  const dashboard = await workbench.dashboard();
  await waitForDashboard(dashboard);
  // ctrlyoke opens its walkthrough when it first activates, which is over by
  // the time the dashboard has loaded.
  await workbench.runCommand("View: Close All Editors");
  return dashboard;
}

/**
 * Runs the recorded hero workflow in the panel. In VS Code, Load from
 * File... is a quick pick of the workspace's workflow files, not the hosted
 * page's path dialog.
 */
async function runHero(workbench: Workbench, dashboard: Frame): Promise<void> {
  await dashboard.getByRole("button", { name: "Open workflow menu" }).click();
  await dashboard.getByRole("option", { name: "Load from File..." }).click();
  await workbench.pick(HERO_WORKFLOW, "notes-tagging-and-search-api");
  await workbench.quickInputClosed();
  const status = stepCount(dashboard);
  await status.getByText(`${HERO_STEP_COUNT} steps`, { exact: true }).waitFor();
  await dashboard
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  await status
    .getByText(new RegExp(`^\\d+/${HERO_STEP_COUNT} done$`))
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  await status
    .getByText(`${HERO_STEP_COUNT} steps`, { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  await dashboard
    .getByText(/^completed$/i)
    .first()
    .waitFor();
  await showProperties(dashboard);
  await blur(dashboard);
}

/**
 * Opens the Workflow Properties drawer if the layout started it collapsed:
 * the walkthrough's text promises the workflow settings beside the output.
 */
async function showProperties(dashboard: Frame): Promise<void> {
  const expand = dashboard.getByRole("button", {
    name: "Expand Workflow Properties",
  });
  if (await expand.isVisible()) await expand.click();
  await waitForStableBox(dashboard.getByTestId("settings-panel"));
}

function openPanel(theme: ThemeName): WorkbenchStill {
  return {
    workbench: true,
    file: `walkthrough-open-panel-${theme}-2400x1500.png`,
    viewport: WINDOW,
    theme,
    async setup(workbench) {
      await workbench.once("open-panel", async () => {
        const dashboard = await arrangeWideDashboard(workbench);
        await runHero(workbench, dashboard);
        // The status item reads "Complete" after a run until the next
        // harness check sets it back to "Ready", which the old still showed.
        await workbench.waitForStatusBarItem(/ctrlyoke .*- Ready/);
      });
      await waitForStableBox(
        (await workbench.dashboard()).getByTestId("output-panel")
      );
    },
  };
}

/** A short built-in template, so the walkthrough's next step runs quickly. */
const TEMPLATE = "Simple Feature";
/** demo-app is a notes API; the feature is one it doesn't have yet. */
const FEATURE_DESCRIPTION =
  "Add a PATCH /notes/:id route that updates a note's text, returns 404 for an unknown id, and has tests in tests/notes.test.ts.";
const WORKFLOW_NAME = "Edit notes";

/**
 * The New Workflow from Template dialog, opened the way the walkthrough's
 * button does: the ctrlyoke command, here through the Command Palette.
 */
async function templateDialog(workbench: Workbench): Promise<void> {
  const dashboard = await arrangeWideDashboard(workbench);
  await workbench.runCommand("ctrlyoke: New Workflow from Template");
  const dialog = dashboard.getByRole("dialog", {
    name: "Create Workflow from Template",
  });
  await dialog.waitFor();
  await dialog.locator("#template-select").click();
  await dashboard.getByRole("button", { name: TEMPLATE, exact: true }).click();
  await dialog
    .getByRole("heading", { name: "Variables" })
    .waitFor({ timeout: 10_000 });
  await dialog
    .getByRole("textbox", { name: "featureDescription" })
    .fill(FEATURE_DESCRIPTION);
  await dialog
    .getByRole("textbox", { name: "Workflow Name" })
    .fill(WORKFLOW_NAME);
  await blur(dashboard);
  // The harness picker fills in its choice (and its quota) a moment later.
  await dashboard.waitForTimeout(500);
  await waitForStableBox(dialog);
}

function createWorkflow(theme: ThemeName): WorkbenchStill {
  return {
    workbench: true,
    file: `walkthrough-create-workflow-${theme}-2400x1500.png`,
    viewport: WINDOW,
    theme,
    async setup(workbench) {
      await workbench.once("create-workflow", () => templateDialog(workbench));
    },
  };
}

export const walkthroughCreateWorkflow: Shot = {
  id: "walkthrough-create-workflow",
  description:
    "#13c walkthrough createWorkflow step: the template dialog filled in, four themes",
  stages: [{ stills: THEME_NAMES.map(createWorkflow) }],
  quantize: true,
};

export const walkthroughOpenPanel: Shot = {
  id: "walkthrough-open-panel",
  description:
    "#13a walkthrough openPanel step: the dashboard after a run, four themes",
  stages: [
    {
      startTag: hero.startTag,
      // Speed 0 jumps each step to its end state; the shot shows the end.
      host: { replay: { bundleDir: hero.bundleDir, speed: 0 } },
      stills: THEME_NAMES.map(openPanel),
    },
  ],
  quantize: true,
};
