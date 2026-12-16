/**
 * Settings pages in the docs: the scope switch (guide/settings.md),
 * Notifications, Status Line, Secrets (workflows/secrets.md) and Worktrees
 * (workflows/worktrees.md). The values they show come from the stage's user
 * and workspace settings, demo-app's `docs-secrets` and `docs-worktree`
 * workflows, and a managed secret set through the tab itself.
 */
import type { Locator, Page } from "playwright";
import {
  loadWorkflow,
  resetPageScroll,
  waitForDashboard,
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import type { Clip, Shot, Still } from "../lib/shot.ts";
import { stepCount } from "./hero.capture.ts";
import { blur } from "./history.capture.ts";

/** The rail and a 640 px content column, as the docs' prose column shows them. */
const WIDE = { width: 900, height: 700 };
/** Tall enough that a long page fits without scrolling. */
const TALL = { width: 900, height: 1600 };
/** Stats & Usage is about 2,550 px; anything shorter scrolls the document. */
const STATS = { width: 900, height: 2800 };
const DUMMY_SECRET = "demo-value-not-real";
/** demo-app's script-only managed-worktree workflow; it keeps its worktree. */
const WORKTREE_WORKFLOW = "docs-worktree.ctrlyoke.yaml";
/** `npm ci` in a fresh worktree, then the type check and tests. */
const WORKTREE_RUN_TIMEOUT_MS = 5 * 60_000;
const MARGIN = 8;

type Scope = "User" | "Workspace";

/** Opens Settings on a tab, in a scope. */
async function openSettings(
  page: Page,
  tab: string,
  scope: Scope = "User"
): Promise<Locator> {
  await waitForDashboard(page);
  await page.getByRole("button", { name: "Open settings" }).click();
  if (scope !== "User") {
    await page.getByRole("button", { name: scope, exact: true }).click();
  }
  const rail = page.getByTestId("settings-tab-rail-scroller");
  const button = rail.getByRole("button", { name: tab, exact: true });
  await waitForStableBox(button);
  await button.click();
  // Released builds have no Developer tab.
  await rail
    .getByRole("button", { name: "Developer", exact: true })
    .evaluate((el) => el.style.setProperty("display", "none"));
  const content = page.getByTestId("settings-page-content");
  await content.waitFor();
  // A page can open scrolled to keep something in view; crops measure from its top.
  await content.evaluate((el) => {
    const scroller = el.closest("[data-settings-content-scroll]");
    if (scroller) scroller.scrollTop = 0;
  });
  await resetPageScroll(page);
  return content;
}

async function boxOf(element: Locator): Promise<Clip> {
  const box = await element.boundingBox();
  if (!box) throw new Error("element is not visible");
  return box;
}

/** The content column from its top down to the bottom of `last`. */
async function columnDownTo(column: Locator, last: Locator): Promise<Clip> {
  // Opening a page can leave a smooth scroll of the document running.
  await resetPageScroll(column.page());
  await waitForStableBox(column);
  await resetPageScroll(column.page());
  const top = await boxOf(column);
  const bottom = await boxOf(last);
  return {
    x: top.x,
    y: top.y,
    width: top.width,
    height: Math.round(bottom.y + bottom.height + MARGIN * 2 - top.y),
  };
}

/** The nearest bordered card around `element`: a settings section or a table row. */
function card(element: Locator): Locator {
  return element.locator(
    "xpath=ancestor::div[contains(concat(' ', @class, ' '), ' border ')][1]"
  );
}

/** Workspace scope on General, scrolled to a setting this workspace overrides. */
async function settingsScopes(page: Page): Promise<Clip> {
  const content = await openSettings(page, "General", "Workspace");
  const setting = content.getByText(/^Step identity colou?rs/i).first();
  // Only the settings scroller: scrollIntoView would scroll the document too.
  await setting.evaluate((el) => {
    const scroller = el.closest("[data-settings-content-scroll]");
    if (!scroller) throw new Error("the setting is not in the settings page");
    scroller.scrollTop +=
      el.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      scroller.clientHeight / 2;
  });
  await resetPageScroll(page);
  // Below the app header: the Settings title row with its scope switch, the
  // rail and the page.
  const header = await boxOf(page.locator("header").first());
  const rail = await boxOf(page.getByTestId("settings-tab-rail-scroller"));
  const top = Math.round(header.y + header.height);
  return {
    x: 0,
    y: top,
    width: WIDE.width,
    height: Math.round(rail.y + rail.height) - top,
  };
}

/** The innermost element of `container` that holds every one of `texts`. */
function sectionWith(container: Locator, ...texts: string[]): Locator {
  let section = container.locator("div");
  for (const text of texts) {
    section = section.filter({ has: container.page().getByText(text) });
  }
  // Document order puts ancestors first.
  return section.last();
}

async function notificationsTab(page: Page): Promise<Clip> {
  // Headless Chromium denies notifications outright ("Blocked"); a person's
  // browser shows the not-yet-asked state until they answer the prompt.
  await page.evaluate(() =>
    Object.defineProperty(Notification, "permission", { get: () => "default" })
  );
  const content = await openSettings(page, "Notifications");
  await content.getByText("Permission not yet granted").waitFor();
  return columnDownTo(
    content,
    sectionWith(content, "Toast notifications", "Controls in-app")
  );
}

async function statusLineTab(page: Page): Promise<Clip> {
  const content = await openSettings(page, "Status Line");
  // Down to the first harness's section (Claude Code), ending on its live
  // preview's note.
  const note = content.getByText(/^Uses your Stats & Usage/).first();
  await note.waitFor();
  return columnDownTo(content, note);
}

/** Sets DEMO_API_KEY as a managed secret, then crops the secrets table. */
async function secretsTab(page: Page): Promise<Clip> {
  const content = await openSettings(page, "Secrets");
  await content.getByRole("button", { name: /Set secret/ }).click();
  const dialog = page.getByRole("dialog", { name: "Set secret" });
  await dialog.locator("#secret-name").fill("DEMO_API_KEY");
  await dialog.locator("#secret-value").fill(DUMMY_SECRET);
  await dialog.locator("#secret-description").fill("Staging notes API key");
  await dialog.getByRole("button", { name: "Set value" }).click();
  await dialog.waitFor({ state: "hidden" });
  const managed = content.getByText(/^Managed · set/);
  await managed.waitFor();
  // Show the workflow the managed secret is used by.
  await card(managed)
    .getByRole("button", { name: /^Used by/ })
    .click();
  await blur(page);
  const header = await boxOf(
    content.getByText("Name", { exact: true }).first()
  );
  const last = await boxOf(
    card(content.getByText("DEMO_WEBHOOK_TOKEN").first())
  );
  const column = await boxOf(content);
  return {
    x: column.x + 12,
    y: header.y - MARGIN * 1.5,
    width: column.width - 24,
    height: last.y + last.height + MARGIN - (header.y - MARGIN * 1.5),
  };
}

/** Runs docs-worktree, which keeps its managed worktree, then lists it. */
async function worktreesTab(page: Page): Promise<Locator> {
  await loadWorkflow(page, `${WORKFLOWS_DIR}/${WORKTREE_WORKFLOW}`);
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  // "2 steps" shows before the run as well as after it.
  await stepCount(page)
    .getByText(/^\d+\/2 done$/)
    .waitFor({ timeout: WORKTREE_RUN_TIMEOUT_MS });
  await stepCount(page)
    .getByText("2 steps", { exact: true })
    .waitFor({ timeout: WORKTREE_RUN_TIMEOUT_MS });
  const content = await openSettings(page, "Worktrees");
  // The list loads in the background; a Refresh mid-load is dropped.
  const owned = content.getByText(/^Owner: ctrlyoke-owned/);
  for (let attempt = 0; !(await owned.isVisible()); attempt++) {
    if (attempt === 20) throw new Error("the kept worktree was never listed");
    await content.getByRole("button", { name: "Refresh" }).click();
    await page.waitForTimeout(1500);
  }
  await content.getByRole("button", { name: "Refresh", exact: true }).waitFor();
  await blur(page);
  return content;
}

/** The content column from the top of `first` to the bottom of `last`. */
async function columnBetween(
  column: Locator,
  first: Locator,
  last: Locator
): Promise<Clip> {
  await resetPageScroll(column.page());
  await waitForStableBox(column);
  const { x, width } = await boxOf(column);
  const top = await boxOf(first);
  const bottom = await boxOf(last);
  const y = Math.round(top.y - MARGIN * 2);
  return {
    x,
    y,
    width,
    height: Math.round(bottom.y + bottom.height + MARGIN * 2) - y,
  };
}

async function statsUsageCollection(page: Page): Promise<Clip> {
  const content = await openSettings(page, "Stats & Usage");
  return columnBetween(
    content,
    content.getByText("Usage collection", { exact: true }),
    content.getByText(/^Choose whether usage percentages/)
  );
}

/** Workspace statistics down to the last Harness share row. */
async function statsUsageWorkspace(page: Page): Promise<Clip> {
  const content = await openSettings(page, "Stats & Usage");
  const shareRows = content.getByText(/^\d+ steps? · /);
  await shareRows.first().waitFor();
  return columnBetween(
    content,
    content.getByText("Workspace statistics", { exact: true }),
    shareRows.last()
  );
}

/** The last element in `matches` that starts above `y`. */
async function lastAbove(matches: Locator, y: number): Promise<Locator> {
  let found: Locator | undefined;
  for (const match of await matches.all()) {
    const box = await match.boundingBox();
    if (box && box.y < y) found = match;
  }
  if (!found) throw new Error("nothing matched above the card");
  return found;
}

/**
 * The Copilot CLI and Claude Code sections, the two with quota readings: each
 * is a harness heading over a bordered usage card.
 */
async function statsUsageHarnessCards(page: Page): Promise<Clip> {
  const content = await openSettings(page, "Stats & Usage");
  const live = content.getByText(/^Quota source: live from provider/);
  await live.nth(1).waitFor();
  // Workspace statistics load later, above the cards, and push them down.
  await content
    .getByText(/^\d+ steps? · /)
    .first()
    .waitFor();
  await waitForStableBox(card(live.nth(1)));
  const firstCard = await boxOf(card(live.nth(0)));
  const heading = await lastAbove(
    content.getByText("Copilot CLI", { exact: true }),
    firstCard.y
  );
  return columnBetween(content, heading, card(live.nth(1)));
}

function still(
  file: string,
  viewport: Still["viewport"],
  setup: Still["setup"]
): Still {
  return { file, viewport, setup };
}

export const settingsDocs: Shot = {
  id: "settings-docs",
  description:
    "Settings pages in the docs: scopes, Notifications, Status Line, Secrets, Worktrees",
  stages: [
    {
      // The recorded quota readings and demo-app's history and token totals.
      host: { history: { exclude: /^docs-/ }, usage: true },
      stills: [
        still(
          "stats-usage-workspace-1344x1456.png",
          STATS,
          statsUsageWorkspace
        ),
        still(
          "stats-usage-harness-cards-1344x988.png",
          STATS,
          statsUsageHarnessCards
        ),
      ],
    },
    {
      workspaceSettings: { ui: { stepColorMode: "harness" } },
      host: {
        userSettings: {
          // The capture home turns quota refresh off; the collection still
          // shows the default.
          usageTracking: { providerRefreshEnabled: null },
          notifications: {
            browser: { mode: "push" },
            events: {
              workflowComplete: "all",
              promptComplete: "none",
              hookEvents: { notification: true },
            },
          },
          statusLine: {
            sharedFormat: [
              { type: "field", field: "model", color: "cyan" },
              { type: "literal", text: " · ", color: "gray" },
              { type: "field", field: "context" },
              { type: "literal", text: " · ", color: "gray" },
              { type: "field", field: "usage1", color: "green" },
              { type: "literal", text: " · ", color: "gray" },
              { type: "field", field: "usage2", color: "magenta" },
            ],
          },
        },
      },
      stills: [
        still("settings-scopes-1800x1312.png", WIDE, settingsScopes),
        still("notifications-tab-1344x3050.png", TALL, notificationsTab),
        still("status-line-tab-1344x1978.png", TALL, statusLineTab),
        still("secrets-tab-1296x588.png", WIDE, secretsTab),
        // Here, where quota refresh is on as it is by default.
        still(
          "stats-usage-collection-1344x1036.png",
          STATS,
          statsUsageCollection
        ),
        // Last: the run's worktree stays.
        still("worktrees-tab-1344x1408.png", TALL, worktreesTab),
      ],
    },
  ],
};
