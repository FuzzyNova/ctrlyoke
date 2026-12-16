/**
 * docs/pro/mobile-setup.md step 1 (and the QR code in
 * docs/guide/remote-dashboard.md): the Server tab turned from localhost to a
 * phone-ready HTTPS server. The dashboard is the hosted one, so `lib/serverDemo.ts`
 * puts Pro on, swaps this machine's real addresses and token for demo ones, and
 * answers "Restart server" with the restart's result: nothing a viewer sees
 * comes from this machine's network.
 *
 * Stills share one host, so each one first does whatever earlier steps it
 * needs that the Server tab doesn't already show, in the order of the doc.
 */
import type { Locator, Page } from "playwright";
import { resetPageScroll, waitForStableBox } from "../lib/dashboard.ts";
import { installServerDemo, type ServerDemo } from "../lib/serverDemo.ts";
import type { Clip, Shot, Still } from "../lib/shot.ts";
import type { Timeline } from "../lib/timeline.ts";
import type { VideoShot } from "../lib/video.ts";
import {
  SERVER_SETUP_BEATS as BEATS,
  SERVER_SETUP_TAKE,
} from "./server-setup.beats.ts";

/** Wide enough for the settings column at the doc's 628 px image width. */
export const STILL_VIEWPORT = { width: 650, height: 1000 };
const MARGIN = 8;
/** Room under the last element, short of the italic note that follows it. */
const BOTTOM_MARGIN = 6;

export interface ServerTab {
  page: Page;
  demo: ServerDemo;
  content: Locator;
}

const bindSelect = (page: Page) =>
  page.getByRole("button", { name: "Choose server bind address" });
const httpsToggle = (page: Page) =>
  page.getByRole("checkbox", { name: /^Enable HTTPS/ });
const generateButton = (page: Page) =>
  page.getByRole("button", { name: "Generate self-signed certificate" });

/**
 * Opens Settings → Server in the Workspace scope behind the demo proxy: the
 * page loads once to find the host, then again so its WebSocket goes through
 * the proxy.
 */
export async function openServerTab(page: Page): Promise<ServerTab> {
  const url = page.url();
  await page.goto("about:blank");
  const demo = await installServerDemo(page);
  await page.goto(url);
  await page.getByRole("button", { name: "Open settings" }).click();
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  const rail = page.getByTestId("settings-tab-rail-scroller");
  const tab = rail.getByRole("button", { name: "Server", exact: true });
  await waitForStableBox(tab);
  await tab.click();
  // Released builds have no Developer tab.
  await rail
    .getByRole("button", { name: "Developer", exact: true })
    .evaluate((el) => el.style.setProperty("display", "none"));
  const content = page.getByTestId("settings-page-content");
  await content.waitFor();
  await bindSelect(page).waitFor();
  await content.evaluate((el) => {
    const scroller = el.closest("[data-settings-content-scroll]");
    if (scroller) scroller.scrollTop = 0;
  });
  await resetPageScroll(page);
  return { page, demo, content };
}

/** Opens the Bind address list. */
export async function openBindList(page: Page): Promise<void> {
  await bindSelect(page).click();
  await page.getByRole("button", { name: /^All interfaces/ }).waitFor();
}

export async function chooseAllInterfaces(page: Page): Promise<void> {
  if ((await bindSelect(page).innerText()).startsWith("All interfaces")) return;
  await openBindList(page);
  await page.getByRole("button", { name: /^All interfaces/ }).click();
  await page
    .getByText(/^Pro Feature$/)
    .first()
    .waitFor();
}

export async function enableHttps(page: Page): Promise<void> {
  if (!(await httpsToggle(page).isChecked())) await httpsToggle(page).click();
  await generateButton(page).waitFor();
}

/** Generates a certificate and waits for its address list. */
export async function generateCertificate(page: Page): Promise<void> {
  await generateButton(page).click();
  await page.getByText(/^Valid /).waitFor();
}

/** Restarts the (demo) server with what the tab now saves. */
export async function restartServer({ page, demo }: ServerTab): Promise<void> {
  demo.armRestart({
    certPath: await page.locator("#tls-cert-path").inputValue(),
    keyPath: await page.locator("#tls-key-path").inputValue(),
  });
  await page
    .getByRole("button", { name: "Restart server", exact: true })
    .click();
  // A browser confirms a restart that changes its own address.
  const confirm = page.getByRole("dialog", { name: "Restart the server?" });
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.getByRole("button", { name: "Restart server" }).click();
  }
  await page.getByRole("link", { name: /^https:\/\// }).waitFor();
}

async function box(element: Locator): Promise<Clip> {
  await waitForStableBox(element);
  const found = await element.boundingBox();
  if (!found) throw new Error("element is not visible");
  return found;
}

/** Below the app header: the Settings title row with its scope switch, then the page. */
async function settingsTop(page: Page): Promise<number> {
  const header = await box(page.locator("header").first());
  return Math.round(header.y + header.height);
}

/** The full-width strip from `top` down to the bottom of `last`, plus a margin. */
async function stripTo(page: Page, top: number, last: Locator): Promise<Clip> {
  await resetPageScroll(page);
  const bottom = await box(last);
  return {
    x: 0,
    y: top,
    width: STILL_VIEWPORT.width,
    height: Math.round(bottom.y + bottom.height + BOTTOM_MARGIN - top),
  };
}

/** Scrolls the settings page so `target` sits near the top of its scroller. */
async function scrollTargetToTop(
  page: Page,
  target: Locator,
  gap = 16
): Promise<number> {
  await target.evaluate((el, gap) => {
    const scroller = el.closest("[data-settings-content-scroll]");
    if (!scroller) throw new Error("not in the settings page");
    scroller.scrollTop +=
      el.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      gap;
  }, gap);
  await resetPageScroll(page);
  const scroller = await box(page.locator("[data-settings-content-scroll]"));
  return Math.round(scroller.y);
}

const httpsSection = (page: Page) =>
  page.getByRole("group").filter({ hasText: "HTTPS / TLS" }).last();

/** Scrolls the HTTPS / TLS frame to the top of the page; returns where its top edge is. */
async function sectionTop(page: Page): Promise<number> {
  const section = httpsSection(page);
  await scrollTargetToTop(page, section);
  return Math.round((await box(section)).y - MARGIN);
}

function still(file: string, setup: (tab: ServerTab) => Promise<Clip>): Still {
  return {
    file,
    viewport: STILL_VIEWPORT,
    async setup(page) {
      return setup(await openServerTab(page));
    },
  };
}

export const serverSetupShot: Shot = {
  id: "server-setup",
  description:
    "Server tab, localhost to HTTPS on all interfaces, with demo addresses (docs/pro/mobile-setup.md)",
  stages: [
    {
      stills: [
        still(
          "desktop-server-setup-01-bind-all-interfaces-1300x738.png",
          async (tab) => {
            await openBindList(tab.page);
            // From the Server port label, below the paragraph the scroller cuts off.
            const port = await box(tab.page.locator("#server-port"));
            return stripTo(
              tab.page,
              Math.round(port.y - 36),
              tab.page.getByRole("button", { name: /^All interfaces/ })
            );
          }
        ),
        still(
          "desktop-server-setup-02-enable-https-1300x630.png",
          async (tab) => {
            await chooseAllInterfaces(tab.page);
            await enableHttps(tab.page);
            return stripTo(
              tab.page,
              await sectionTop(tab.page),
              generateButton(tab.page)
            );
          }
        ),
        still(
          "desktop-server-setup-03-certificate-generated-1300x710.png",
          async (tab) => {
            await chooseAllInterfaces(tab.page);
            await enableHttps(tab.page);
            await generateCertificate(tab.page);
            return stripTo(
              tab.page,
              await sectionTop(tab.page),
              tab.page.getByText(/^localhost\s*·/)
            );
          }
        ),
        still(
          "desktop-server-setup-04-server-running-1300x710.png",
          async (tab) => {
            await chooseAllInterfaces(tab.page);
            await enableHttps(tab.page);
            await generateCertificate(tab.page);
            await restartServer(tab);
            return stripTo(
              tab.page,
              await settingsTop(tab.page),
              tab.page.getByRole("button", { name: "Regenerate token" })
            );
          }
        ),
        still("desktop-server-setup-05-qr-code-1300x1214.png", async (tab) => {
          await chooseAllInterfaces(tab.page);
          await enableHttps(tab.page);
          await generateCertificate(tab.page);
          await restartServer(tab);
          await tab.page
            .getByRole("button", { name: "Show QR code to open on your phone" })
            .click();
          const qr = tab.page
            .locator("canvas")
            .locator("xpath=ancestor::div[1]");
          await qr.waitFor();
          return stripTo(tab.page, await settingsTop(tab.page), qr);
        }),
      ],
    },
  ],
};

/**
 * The doc shows the clip at 650 px wide: a 650x500 page recorded at 2x is
 * exactly 1300x1000, so it plays at its native resolution on a 2x screen.
 */
const VIDEO_VIEWPORT = { width: 650, height: 500 };

let videoTab: ServerTab | undefined;

/** Smoothly scrolls the settings page so `target` sits `gap` below its top. */
async function glideTo(page: Page, target: Locator, gap = 16): Promise<void> {
  await target.evaluate((el, gap) => {
    const scroller = el.closest("[data-settings-content-scroll]");
    if (!scroller) throw new Error("not in the settings page");
    scroller.scrollTo({
      top:
        scroller.scrollTop +
        el.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        gap,
      behavior: "smooth",
    });
  }, gap);
  await page.waitForTimeout(900);
}

async function glideToTop(page: Page): Promise<void> {
  await page.locator("[data-settings-content-scroll]").evaluate((scroller) => {
    scroller.scrollTo({ top: 0, behavior: "smooth" });
  });
  await page.waitForTimeout(900);
}

async function prepareVideo(page: Page): Promise<void> {
  videoTab = await openServerTab(page);
}

async function recordVideo(page: Page, timeline: Timeline): Promise<void> {
  if (!videoTab) throw new Error("the Server tab was not opened");
  const tab = videoTab;
  await timeline.hold(1.2);

  await glideTo(page, bindSelect(page), 200);
  await timeline.click(bindSelect(page), BEATS.BIND_OPEN);
  const allInterfaces = page.getByRole("button", { name: /^All interfaces/ });
  await allInterfaces.waitFor();
  await timeline.hold(0.9);
  await timeline.click(allInterfaces, BEATS.BIND_PICK);
  await timeline.hold(0.8);

  await glideTo(page, httpsSection(page));
  await timeline.click(httpsToggle(page), BEATS.HTTPS);
  await generateButton(page).waitFor();
  await glideTo(page, httpsSection(page), 8);
  await timeline.hold(0.5);
  await glideTo(page, generateButton(page), 200);
  await timeline.hold(0.4);
  await timeline.click(generateButton(page), BEATS.CERT);
  await page.getByText(/^Valid /).waitFor();
  timeline.mark(BEATS.CERT_DONE);
  await timeline.hold(2);

  await glideToTop(page);
  tab.demo.armRestart({
    certPath: await page.locator("#tls-cert-path").inputValue(),
    keyPath: await page.locator("#tls-key-path").inputValue(),
  });
  await timeline.hold(0.5);
  await timeline.click(
    page.getByRole("button", { name: "Restart server", exact: true }),
    BEATS.RESTART
  );
  // A browser confirms a restart that changes its own address.
  const confirm = page.getByRole("dialog", { name: "Restart the server?" });
  if (await confirm.isVisible().catch(() => false)) {
    await timeline.hold(0.9);
    await timeline.click(
      confirm.getByRole("button", { name: "Restart server" }),
      BEATS.CONFIRM
    );
  }
  await page.getByRole("link", { name: /^https:\/\// }).waitFor();
  timeline.mark(BEATS.RUNNING);
  await timeline.hold(1.6);

  await timeline.click(
    page.getByRole("button", { name: "Show QR code to open on your phone" }),
    BEATS.QR
  );
  const qr = page.locator("canvas").locator("xpath=ancestor::div[1]");
  await qr.waitFor();
  await glideTo(page, qr, 150);
  timeline.mark(BEATS.DONE);
  await timeline.hold(2.5);
}

/**
 * docs/pro/mobile-setup.md's "Watch the computer setup": the Server tab from
 * localhost to a running HTTPS server and its QR code. The edit is
 * `compositions/ServerSetup.tsx`.
 */
export const serverSetupVideo: VideoShot = {
  id: "server-setup",
  description:
    "Server setup clip: bind to all interfaces, HTTPS, certificate, restart, QR code",
  composition: "ServerSetup",
  outputs: {
    av1: "desktop-server-setup-av1-1300x1000.mp4",
    h264: { file: "desktop-server-setup-h264-650x500.mp4", width: 650 },
    // The QR code up, the finished state.
    poster: {
      file: "desktop-server-setup-poster-1300x1000.webp",
      atSeconds: -1,
    },
  },
  takes: [
    {
      id: SERVER_SETUP_TAKE,
      viewport: VIDEO_VIEWPORT,
      prepare: prepareVideo,
      record: recordVideo,
    },
  ],
};
