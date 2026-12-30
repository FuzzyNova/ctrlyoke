/**
 * Shot list #13: the VS Code walkthrough's step images, in all four themes.
 *
 * `walkthrough-verify-harness` is two halves of the hosted dashboard. Left:
 * the "No CLI coding agent is available" panel on a host with every harness
 * CLI hidden. Right: the harness picker with detected harnesses. Each half is
 * the dashboard at 600×690 CSS px, captured at 2×.
 *
 * `walkthrough-open-panel` and `walkthrough-create-workflow` show VS Code
 * itself (lib/workbench.ts): a 1200×750 window captured at 2× and shipped at
 * 1.5× (`SHIPPED_SCALE`), with the ctrlyoke view
 * moved to the primary side bar so its icon shows in the activity bar, and
 * the side bar widened until the dashboard takes its wide layout.
 *
 * `walkthrough-get-help` asks the built-in ctrlyoke-tech-support agent one
 * question live (OpenCode's free model, no sign-in), then opens the Agent
 * picker over the answer. `walkthrough-install-cli` runs the CLI in the
 * integrated terminal, maximized. `walkthrough-run-workflow` is a GIF of the
 * hero replay in the same wide dashboard: Run, two steps streaming, the plan
 * step's end condition passing, and the third step starting.
 */
import os from "node:os";
import path from "node:path";
import type { Frame, Locator } from "playwright";
import {
  openWorkflowProperties,
  resetPageScroll,
  waitForDashboard,
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import { findRunFixture } from "../lib/runs.ts";
import type {
  Composite,
  Shot,
  Still,
  WorkbenchClip,
  WorkbenchStill,
} from "../lib/shot.ts";
import { THEME_NAMES, type ThemeName } from "../lib/themes.ts";
import type { Workbench } from "../lib/workbench.ts";
import { HERO_WORKFLOW, stepCount, stepsDone } from "./hero.capture.ts";
import { HERO_STEP_COUNT } from "./hero.beats.ts";
import { blur } from "./history.capture.ts";

const HALF = { width: 600, height: 690 };
/** The VS Code window's CSS size: 2400×1500 at 2×, 1800×1125 as shipped. */
const WINDOW = { width: 1200, height: 750 };
/**
 * The walkthrough's 20 stills and GIF download with every install, so they
 * ship at 1.5×, scaled down from the 2× capture: at 2× they total over 4 MB
 * against a ~3 MB budget (dev/implemented/SCREENSHOTS_AND_MEDIA_PLAN.md #13,
 * "Budget"). The GIF is already 1×.
 */
const SHIPPED_SCALE = 1.5;

function shippedSize(viewport: { width: number; height: number }) {
  return {
    width: viewport.width * SHIPPED_SCALE,
    height: viewport.height * SHIPPED_SCALE,
  };
}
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
    downscaleTo: shippedSize(HALF),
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
    downscaleTo: shippedSize(HALF),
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
    file: `walkthrough-verify-harness-${theme}-1800x1035.png`,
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
 * Loads a workspace workflow file into the panel and waits for its steps. In
 * VS Code, Load from File... is a quick pick of the workspace's workflow
 * files, not the hosted page's path dialog.
 */
async function loadInPanel(
  workbench: Workbench,
  dashboard: Frame,
  file: string,
  steps: number
): Promise<void> {
  await dashboard.getByRole("button", { name: "Open workflow menu" }).click();
  await dashboard.getByRole("option", { name: "Load from File..." }).click();
  await workbench.pick(
    file,
    path.basename(file).replace(/\.ctrlyoke\..*$/, "")
  );
  await workbench.quickInputClosed();
  await stepCount(dashboard)
    .getByText(stepTotal(steps), { exact: true })
    .waitFor();
}

/** The status row's text for an idle or finished workflow. */
function stepTotal(steps: number): string {
  return steps === 1 ? "1 step" : `${steps} steps`;
}

function runButton(dashboard: Frame) {
  return dashboard.getByRole("button", {
    name: "Run",
    description: "Run draft",
  });
}

/**
 * Runs the loaded workflow of `steps` steps to the end. The status row reads
 * "2/6 done" while it runs and "6 steps" again once it has finished.
 */
async function runToEnd(
  dashboard: Frame,
  steps: number,
  timeout: number
): Promise<void> {
  const status = stepCount(dashboard);
  await runButton(dashboard).click();
  await status
    .getByText(new RegExp(`^\\d+/${steps} done$`))
    .waitFor({ timeout });
  await status
    .getByText(stepTotal(steps), { exact: true })
    .waitFor({ timeout });
  await dashboard
    .getByText(/^completed$/i)
    .first()
    .waitFor();
}

/** Runs the recorded hero workflow in the panel. */
async function runHero(workbench: Workbench, dashboard: Frame): Promise<void> {
  await loadInPanel(workbench, dashboard, HERO_WORKFLOW, HERO_STEP_COUNT);
  await runToEnd(dashboard, HERO_STEP_COUNT, RUN_TIMEOUT_MS);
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
    file: `walkthrough-open-panel-${theme}-1800x1125.png`,
    viewport: WINDOW,
    downscaleTo: shippedSize(WINDOW),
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
    file: `walkthrough-create-workflow-${theme}-1800x1125.png`,
    viewport: WINDOW,
    downscaleTo: shippedSize(WINDOW),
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

/** demo-app's copy of the get-help fixture, which the panel loads. */
const HELP_WORKFLOW = `${WORKFLOWS_DIR}/help-me-understand-ctrlyoke.ctrlyoke.yaml`;
/** OpenCode's free model answers in well under a minute; its startup can stall. */
const ANSWER_TIMEOUT_MS = 5 * 60_000;

/** Wheels the output pane to its top: it follows a run's end and ignores scrollTop. */
async function wheelOutputToTop(
  workbench: Workbench,
  dashboard: Frame
): Promise<void> {
  const box = await dashboard.getByTestId("output-panel").boundingBox();
  if (!box) throw new Error("the output pane is not visible");
  await workbench.page.mouse.move(
    box.x + box.width / 2,
    box.y + box.height / 2
  );
  for (let turn = 0; turn < 20; turn++) {
    await workbench.page.mouse.wheel(0, -2000);
    await workbench.page.waitForTimeout(50);
  }
  // Wheeling past the output's top scrolls the dashboard document itself.
  await resetPageScroll(dashboard);
}

/**
 * Hides the output's CLI command rows with its own filter. The OpenCode
 * command wraps its three temp file paths over a dozen lines between the
 * question and the answer, and starts with the executable's path, which is
 * under the real user folder (the capture home doesn't move global npm).
 */
async function hideCliCommands(dashboard: Frame): Promise<void> {
  await dashboard.getByRole("button", { name: "Filter output" }).click();
  const filters = dashboard.getByRole("complementary", {
    name: "Output filters",
  });
  await filters.getByRole("checkbox", { name: "CLI Command" }).uncheck();
  await dashboard.getByRole("button", { name: "Close output filters" }).click();
  await filters.waitFor({ state: "hidden" });
}

/** Fails if the user's name shows anywhere in the dashboard's text. */
async function assertNoUserName(dashboard: Frame): Promise<void> {
  const name = os.userInfo().username;
  const found = await dashboard.evaluate(
    (wanted) => document.body.innerText.toLowerCase().includes(wanted),
    name.toLowerCase()
  );
  if (found) throw new Error("the dashboard shows this machine's user name");
}

/** Asks the tech-support agent its question once, and shows the answer's start. */
async function askTechSupport(workbench: Workbench): Promise<void> {
  const dashboard = await arrangeWideDashboard(workbench);
  await loadInPanel(workbench, dashboard, HELP_WORKFLOW, 1);
  await runToEnd(dashboard, 1, ANSWER_TIMEOUT_MS);
  await showProperties(dashboard);
  await hideCliCommands(dashboard);
  await wheelOutputToTop(workbench, dashboard);
  await blur(dashboard);
}

/** The Agent picker, opened if a theme switch or an earlier still closed it. */
async function openAgentPicker(dashboard: Frame): Promise<Locator> {
  const trigger = dashboard.locator("#settings-agent");
  if ((await trigger.getAttribute("aria-expanded")) !== "true") {
    await trigger.click();
  }
  const list = dashboard.getByRole("listbox").last();
  await list.waitFor();
  return list;
}

function getHelp(theme: ThemeName): WorkbenchStill {
  return {
    workbench: true,
    file: `walkthrough-get-help-${theme}-1800x1125.png`,
    viewport: WINDOW,
    downscaleTo: shippedSize(WINDOW),
    theme,
    async setup(workbench) {
      await workbench.once("get-help", () => askTechSupport(workbench));
      const dashboard = await workbench.dashboard();
      await waitForStableBox(await openAgentPicker(dashboard));
      await waitForStableBox(dashboard.getByTestId("output-panel"));
      await assertNoUserName(dashboard);
    },
  };
}

export const walkthroughGetHelp: Shot = {
  id: "walkthrough-get-help",
  description:
    "#13e walkthrough getHelp step: the Agent picker over a tech-support answer, four themes",
  stages: [
    {
      workflows: ["help-me-understand-ctrlyoke.ctrlyoke.yaml"],
      stills: THEME_NAMES.map(getHelp),
    },
  ],
  quantize: true,
};

const TERMINAL_TIMEOUT_MS = 30_000;

/** The integrated terminal's text, from its DOM renderer. */
function terminalRows(workbench: Workbench): Locator {
  return workbench.page.locator(".part.panel .xterm-rows");
}

/**
 * Types a command at the terminal's prompt and waits until the screen's text,
 * one line per row and trimmed, matches `done`. (A locator's `hasText` reads
 * `textContent`, which runs the rows together.)
 */
async function runInTerminal(
  workbench: Workbench,
  command: string,
  done: RegExp
): Promise<void> {
  await workbench.page.keyboard.type(command, { delay: 20 });
  await workbench.page.keyboard.press("Enter");
  await terminalRows(workbench).evaluate(
    (rows, [source, flags]) =>
      new Promise<void>((resolve) => {
        const pattern = new RegExp(source, flags);
        const check = () => {
          if (pattern.test((rows as HTMLElement).innerText.trim())) resolve();
          else setTimeout(check, 100);
        };
        check();
      }),
    [done.source, done.flags] as const,
    { timeout: TERMINAL_TIMEOUT_MS }
  );
}

/**
 * A PowerShell terminal in the maximized panel, cleared, then the CLI's
 * version and help: the ctrlyoke command works in VS Code's terminals.
 */
async function cliInTerminal(workbench: Workbench): Promise<void> {
  await workbench.dismissNotifications();
  // ctrlyoke opens its walkthrough by the time the dashboard has rendered
  // (narrow in the secondary side bar, so without the wide layout's header).
  await workbench.dashboard();
  await workbench.runCommand("View: Close All Editors");
  await workbench.setPartVisible("auxiliarybar", false);
  await workbench.setPartVisible("sidebar", false);
  await workbench.runCommand("Terminal: Create New Terminal");
  await terminalRows(workbench)
    .filter({ hasText: /PS .*>/ })
    .waitFor();
  await workbench.runCommand("View: Toggle Maximized Panel");
  await workbench.page.locator(".part.panel .xterm").click();
  // A cleared screen is the prompt alone.
  await runInTerminal(workbench, "Clear-Host", /^PS [^\n]*>$/);
  await runInTerminal(workbench, "ctrlyoke --version", /^\d+\.\d+\.\d+$/m);
  await runInTerminal(workbench, "ctrlyoke --help", /^Documentation:.*\n.*>$/m);
}

function installCli(theme: ThemeName): WorkbenchStill {
  return {
    workbench: true,
    file: `walkthrough-install-cli-${theme}-1800x1125.png`,
    viewport: WINDOW,
    downscaleTo: shippedSize(WINDOW),
    theme,
    async setup(workbench) {
      await workbench.once("install-cli", () => cliInTerminal(workbench));
    },
  };
}

export const walkthroughInstallCli: Shot = {
  id: "walkthrough-install-cli",
  description:
    "#13 walkthrough installCli step: ctrlyoke --version and --help in the terminal, four themes",
  stages: [
    {
      // --help has grown since the first capture; at the default 14 px its
      // top and the --version lines scroll off.
      host: { vscodeSettings: { "terminal.integrated.fontSize": 12 } },
      stills: THEME_NAMES.map(installCli),
    },
  ],
  quantize: true,
};

/** The hero run's step whose end condition the GIF shows passing. */
const EC_STEP = 2;
/** Long thinking pauses play as this, so the two steps take about 16 s. */
const GIF_MAX_GAP_MS = 1_500;

/** The hero loaded in the wide dashboard, properties collapsed so the output gets the room. */
async function heroReadyToRun(workbench: Workbench): Promise<void> {
  const dashboard = await arrangeWideDashboard(workbench);
  await loadInPanel(workbench, dashboard, HERO_WORKFLOW, HERO_STEP_COUNT);
  const collapse = dashboard.getByRole("button", {
    name: "Collapse workflow properties",
  });
  if (await collapse.isVisible()) await collapse.click();
  await blur(dashboard);
  const output = await dashboard.getByTestId("output-panel").boundingBox();
  if (!output) throw new Error("the output pane is not visible");
  // Where the pointer starts, drawn, in the empty output.
  await workbench.glideTo(
    output.x + output.width * 0.45,
    output.y + output.height * 0.55,
    0
  );
}

/** Clicks Run, then marks each step boundary the GIF cuts at. */
async function recordRun(
  workbench: Workbench,
  mark: (name: string) => void
): Promise<void> {
  const dashboard = await workbench.dashboard();
  const status = stepCount(dashboard);
  await workbench.page.waitForTimeout(400);
  const run = await runButton(dashboard).boundingBox();
  if (!run) throw new Error("the Run button is not visible");
  await workbench.glideTo(run.x + run.width / 2, run.y + run.height / 2, 700);
  await workbench.page.waitForTimeout(150);
  await workbench.page.mouse.down();
  await workbench.page.mouse.up();
  mark("click");
  // Out of the way of the streaming output.
  await workbench.glideTo(run.x + run.width / 2, run.y + run.height * 3, 500);
  await status
    .getByText(stepsDone(1, HERO_STEP_COUNT), { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  mark("step1");
  await status
    .getByText(stepsDone(EC_STEP, HERO_STEP_COUNT), { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  mark("condition");
  // The next step's first output.
  await workbench.page.waitForTimeout(1_800);
  mark("next");
  await workbench.hidePointer();
}

const runWorkflowGif: WorkbenchClip = {
  file: "walkthrough-run-workflow-dark-1200x750.gif",
  viewport: WINDOW,
  setup: heroReadyToRun,
  record: recordRun,
  // About 7 s and 0.7 MB from a 21 s take. The fast-forwards keep 2 distinct
  // frames a second: streaming text changes most of the frame every frame,
  // and with every frame kept the GIF is over 1.5 MB.
  segments: [
    { from: "start", to: "click", rate: 1 },
    { from: "click", to: "step1", rate: 4, fps: 2 },
    { from: "step1", to: "condition", rate: 6, fps: 2 },
    { from: "condition", to: "next", rate: 1 },
  ],
  gif: { width: 1200, fps: 5 },
};

export const walkthroughRunWorkflow: Shot = {
  id: "walkthrough-run-workflow",
  description:
    "#13d walkthrough runWorkflow step: a GIF of Run, an end condition passing and the next step",
  stages: [
    {
      startTag: hero.startTag,
      host: {
        replay: { bundleDir: hero.bundleDir, maxGapMs: GIF_MAX_GAP_MS },
      },
      stills: [],
      clips: [runWorkflowGif],
    },
  ],
};
