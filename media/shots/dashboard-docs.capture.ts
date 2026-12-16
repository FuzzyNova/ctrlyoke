/**
 * docs/guide/dashboard.md: the layout tour, the Continuing banner, the step
 * menu and the Workflows menu. The tour and the step stills replay the hero
 * run (six steps on six harnesses); the Workflows menu opens over demo-app's
 * recorded history (lib/history.ts).
 */
import type { Locator, Page } from "playwright";
import {
  loadWorkflow,
  resetPageScroll,
  waitForDashboard,
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import { findRunFixture } from "../lib/runs.ts";
import type { Clip, Shot, Still } from "../lib/shot.ts";
import { HERO_STEP_COUNT } from "./hero.beats.ts";
import { HERO_WORKFLOW_NAME, stepCount, stepsDone } from "./hero.capture.ts";
import { openHeroRun, startHeroRun } from "./hero-run.ts";
import { blur, openWorkflowList, workflowRow } from "./history.capture.ts";

const VIEWPORT = { width: 1280, height: 800 };
/** Speed 0 still plays each step's events: about a minute to reach step 4. */
const RUN_TIMEOUT_MS = 5 * 60_000;
const hero = findRunFixture("hero");
/** An event in the middle of step 4 (`implement`, Copilot CLI), which streams diffs. */
const TOUR_PAUSE_AT = 110;
const TOUR_PROMPT = "Also check that DELETE returns 404 for unknown ids.";
/** The step whose menu is shown; the menu covers the steps below it. */
const MENU_STEP = 4;
/** The step the run is rewound to for the Continuing banner. */
const CONTINUE_FROM_STEP = 5;
/** A starred workflow in the recorded history, so its menu offers Remove from Favorites. */
const FAVORITE_WORKFLOW = "lint and format";
/**
 * demo-app's live interactive step: OpenCode's free model reads every file one
 * at a time, so the step stays running, its terminal live, while the capture
 * steers it.
 */
const STEER_WORKFLOW = "docs-steer.ctrlyoke.yaml";
const STEER_PROMPT = "Also flag any route that returns 500 for bad input.";
/** The harness's startup, until its terminal is live. */
const LIVE_STEP_TIMEOUT_MS = 120_000;
/** Context kept around a menu or banner crop, in CSS px. */
const CROP_MARGIN = 16;

function still(file: string, setup: Still["setup"]): Still {
  return { file, viewport: VIEWPORT, setup };
}

function stepButton(page: Page, step: number): Locator {
  return page.getByRole("button", { name: new RegExp(`^Step ${step}$`) });
}

async function boxOf(element: Locator): Promise<Clip> {
  const box = await element.boundingBox();
  if (!box) throw new Error("element is not visible");
  return box;
}

const BADGE_SIZE = 34;

/**
 * Draws the tour's numbered callouts over the page, in order. Each badge sits
 * `dx` px right of its anchor's text, on that row: every area's title row has
 * empty space there, so no badge covers anything the docs describe. The text
 * is measured, not the element, which may stretch to fill its row.
 */
async function drawCallouts(
  page: Page,
  anchors: { anchor: Locator; dx: number }[]
): Promise<void> {
  const points = [];
  for (const { anchor, dx } of anchors) {
    const box = await anchor.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      const own = element.getBoundingClientRect();
      return { right: text.width ? text.right : own.right, own };
    });
    points.push({ x: box.right + dx, y: box.own.y + box.own.height / 2 });
  }
  await page.evaluate(
    ([badges, size]) => {
      for (const [index, { x, y }] of badges.entries()) {
        const badge = document.createElement("div");
        badge.textContent = String(index + 1);
        Object.assign(badge.style, {
          position: "fixed",
          left: `${x - size / 2}px`,
          top: `${y - size / 2}px`,
          width: `${size}px`,
          height: `${size}px`,
          borderRadius: "50%",
          background: "#f5b81f",
          color: "#111",
          font: `700 ${Math.round(size * 0.55)}px/${size}px system-ui, sans-serif`,
          textAlign: "center",
          boxShadow: "0 0 0 2px rgba(0,0,0,0.55), 0 3px 10px rgba(0,0,0,0.5)",
          zIndex: "2147483647",
          pointerEvents: "none",
        });
        document.body.append(badge);
      }
    },
    [points, BADGE_SIZE] as const
  );
}

/** The hero run paused mid-step 4, a prompt drafted, and the five areas numbered. */
async function tour(page: Page): Promise<void> {
  await waitForDashboard(page);
  await startHeroRun(page);
  await stepCount(page)
    .getByText(stepsDone(3, HERO_STEP_COUNT), { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  const editor = page.getByRole("textbox", { name: "Prompt editor" });
  await editor.click();
  await page.keyboard.type(TOUR_PROMPT);
  await blur(page);
  await resetPageScroll(page);
  const title = (area: string, text: RegExp): Locator =>
    page.getByTestId(area).getByText(text).first();
  await drawCallouts(page, [
    {
      anchor: page
        .getByRole("button", { name: "Edit workflow name" })
        .getByText(HERO_WORKFLOW_NAME, { exact: true }),
      dx: 48,
    },
    { anchor: title("prompts-panel", /^steps$/i), dx: 30 },
    {
      anchor: title("output-panel", /^terminal$/i),
      dx: 140,
    },
    {
      anchor: title("editor-panel", /^editor$/i),
      dx: 185,
    },
    { anchor: title("settings-panel", /^harness setup$/i), dx: 50 },
  ]);
}

/** Right-clicks a step and returns the crop around its menu and the steps panel. */
async function stepMenu(page: Page): Promise<Clip> {
  await openHeroRun(page);
  await stepButton(page, MENU_STEP).click({ button: "right" });
  const menu = page.getByRole("menu").last();
  await waitForStableBox(menu);
  const box = await boxOf(menu);
  const top = Math.max(0, box.y - 140);
  return {
    x: 0,
    y: top,
    width: 640,
    height: Math.min(VIEWPORT.height, box.y + box.height + CROP_MARGIN) - top,
  };
}

/** Rewinds the finished run to a step and returns the header strip with its banner. */
async function continuingBanner(page: Page): Promise<Clip> {
  await openHeroRun(page);
  await stepButton(page, CONTINUE_FROM_STEP).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Set Start Position" }).click();
  await page.getByRole("button", { name: "Set Position" }).click();
  const banner = page.getByText(
    `Continuing run from step ${CONTINUE_FROM_STEP}`
  );
  await banner.waitFor();
  await resetPageScroll(page);
  // Down to the bottom of the pane headers below the banner.
  const output = await boxOf(page.getByTestId("output-panel"));
  return { x: 0, y: 0, width: VIEWPORT.width, height: output.y + 30 };
}

/**
 * The prompt editor's Run menu while a live interactive step runs, with a
 * steer message drafted. Send Steer Message is enabled only once the step's
 * terminal is live.
 */
async function runMenuSteer(page: Page): Promise<Clip> {
  await loadWorkflow(page, `${WORKFLOWS_DIR}/${STEER_WORKFLOW}`);
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  await page.getByRole("textbox", { name: "Prompt editor" }).click();
  await page.keyboard.type(STEER_PROMPT);
  const steer = page.getByRole("option", { name: "Send Steer Message" });
  const deadline = Date.now() + LIVE_STEP_TIMEOUT_MS;
  for (;;) {
    await page.getByRole("button", { name: "More options" }).click();
    await steer.waitFor();
    if (await steer.isEnabled()) break;
    if (Date.now() > deadline) {
      throw new Error("the step's terminal never went live to steer");
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1000);
  }
  await waitForStableBox(steer);
  await resetPageScroll(page);
  const editor = await boxOf(page.getByTestId("editor-panel"));
  const x = Math.round(editor.x);
  return {
    x,
    y: editor.y,
    // The menu opens past the editor's right edge, over Workflow Properties.
    width: VIEWPORT.width - x,
    height: VIEWPORT.height - editor.y,
  };
}

/** The Workflows menu with a favorite's right-click menu open. */
async function workflowMenu(page: Page): Promise<Clip> {
  await waitForDashboard(page);
  await openWorkflowList(page);
  await workflowRow(page, FAVORITE_WORKFLOW).click({ button: "right" });
  const menu = page.getByRole("menu").last();
  await waitForStableBox(menu);
  const list = await boxOf(page.locator(".workflow-dropdown-menu"));
  const context = await boxOf(menu);
  return {
    x: list.x,
    y: list.y,
    width: list.width,
    height: Math.min(
      list.height,
      context.y + context.height + CROP_MARGIN - list.y
    ),
  };
}

export const dashboardDocs: Shot = {
  id: "dashboard-docs",
  description:
    "docs/guide/dashboard.md: layout tour, Continuing banner, step menu, Workflows menu",
  stages: [
    {
      startTag: hero.startTag,
      host: {
        replay: { bundleDir: hero.bundleDir, speed: 0, pauseAt: TOUR_PAUSE_AT },
      },
      stills: [still("dashboard-tour-annotated-2560x1600.png", tour)],
    },
    {
      startTag: hero.startTag,
      // Speed 0 jumps each step to its end state; these show a finished run.
      host: { replay: { bundleDir: hero.bundleDir, speed: 0 } },
      stills: [
        still("step-context-menu-1280x1118.png", stepMenu),
        // Last: it rewinds the run the step menu shows finished.
        still("dashboard-continuing-banner-2560x200.png", continuingBanner),
      ],
    },
    {
      stills: [still("run-menu-steer-2078x360.png", runMenuSteer)],
    },
    {
      host: { history: { exclude: /^docs-/ } },
      now: "2026-10-15T17:00:00Z",
      stills: [still("workflow-menu-1280x898.png", workflowMenu)],
    },
  ],
};
