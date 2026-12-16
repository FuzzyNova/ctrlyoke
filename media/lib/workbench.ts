/**
 * Drives the capture host's VS Code window itself, not the hosted page, for
 * stills of the workbench (the walkthrough media). The host opens a Chromium
 * debugging port on its renderer (dev-host's CTRLYOKE_DEV_HOST_RENDERER_PORT),
 * and Playwright attaches to the workbench page over CDP.
 *
 * The window is emulated at the still's CSS size and scale
 * (`Emulation.setDeviceMetricsOverride`), so the frame is exact whatever the
 * real window or display scaling. The native window controls are not part of
 * the page, so they never show.
 */
import { writeFileSync } from "node:fs";
import {
  chromium,
  type Browser,
  type CDPSession,
  type Frame,
  type Page,
} from "playwright";
import { WORKBENCH_RENDERER_PORT } from "./devHost.ts";
import type { Clip } from "./shot.ts";
import { THEMES, type ThemeName } from "./themes.ts";

/** The development extension's id (publisher.name in package.json). */
const CTRLYOKE_EXTENSION_ID = "fuzzynova.ctrlyoke";
const CONNECT_TIMEOUT_MS = 30_000;
const DASHBOARD_TIMEOUT_MS = 30_000;
const THEME_TIMEOUT_MS = 30_000;
/** Quick input rows filter as you type; give the list a moment to settle. */
const QUICK_INPUT_SETTLE_MS = 400;
const QUICK_PICK_ATTEMPTS = 10;
const NOTIFICATION_ATTEMPTS = 5;
const COMMAND_ATTEMPTS = 3;
/** A quick input that doesn't take text this soon has closed. */
const QUICK_INPUT_TIMEOUT_MS = 5_000;
/** How long the status bar and badges must hold still before a capture. */
const CHROME_STABLE_MS = 3_000;
const CHROME_SETTLE_TIMEOUT_MS = 60_000;

interface QuickPickRow {
  index: number;
  label: string;
  focused: boolean;
}

/** Workbench parts by their `.part.<name>` class, with the command that toggles each. */
const PART_TOGGLES = {
  sidebar: "View: Toggle Primary Side Bar Visibility",
  auxiliarybar: "View: Toggle Secondary Side Bar Visibility",
  panel: "View: Toggle Panel Visibility",
} as const;

export type WorkbenchPart = keyof typeof PART_TOGGLES;

export interface WorkbenchSize {
  width: number;
  height: number;
  scale: number;
}

const POINTER_ID = "ctrlyoke-media-pointer";
/** A plain arrow's outline (white, dark edge), its tip at the box's top left. */
const POINTER_ARROW = "M2 1.5v16.2l4.3-4.1 2.9 6.6 2.7-1.2-2.9-6.5h6z";
const POINTER_STEP_MS = 16;

export class Workbench {
  private readonly prepared = new Map<string, Promise<unknown>>();
  /** Where `glideTo` last left the pointer. */
  private pointer = { x: 0, y: 0 };
  private readonly browser: Browser;
  private readonly cdp: CDPSession;
  readonly page: Page;

  private constructor(browser: Browser, page: Page, cdp: CDPSession) {
    this.browser = browser;
    this.page = page;
    this.cdp = cdp;
  }

  /** Attaches to the host's workbench page on `port`, retrying while it starts. */
  static async connect(port = WORKBENCH_RENDERER_PORT): Promise<Workbench> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    for (;;) {
      try {
        const browser = await chromium.connectOverCDP(
          `http://127.0.0.1:${port}`
        );
        const page = browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) =>
            candidate.url().includes("/workbench/workbench")
          );
        if (page) {
          const cdp = await page.context().newCDPSession(page);
          return new Workbench(browser, page, cdp);
        }
        await browser.close();
      } catch (error) {
        if (Date.now() > deadline) throw error;
      }
      if (Date.now() > deadline) {
        throw new Error(`no VS Code workbench page on renderer port ${port}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  /**
   * Lays the workbench out at `width`×`height` CSS px and captures at `scale`.
   * Playwright's own viewport emulation doesn't reach a CDP-attached page.
   */
  async resize({ width, height, scale }: WorkbenchSize): Promise<void> {
    await this.cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: scale,
      mobile: false,
    });
    await this.page.waitForFunction(
      ([w, h]) => innerWidth === w && innerHeight === h,
      [width, height] as const
    );
  }

  /**
   * Runs `key` once per connection: a stage's stills share one window, so
   * the arrangement every theme shows is made by the first still only.
   */
  once<T>(key: string, arrange: () => Promise<T>): Promise<T> {
    let result = this.prepared.get(key) as Promise<T> | undefined;
    if (!result) {
      result = arrange();
      this.prepared.set(key, result);
    }
    return result;
  }

  private get quickInput() {
    return this.page.locator(".quick-input-widget");
  }

  /**
   * Picks the quick input row labelled exactly `label` after typing `filter`
   * (the label itself when omitted). Enter alone would take the first row,
   * which is often a fuzzy match for another command.
   */
  async pick(label: string, filter = label): Promise<void> {
    const box = this.quickInput.locator("input");
    const fill = (text: string) =>
      box.fill(text, { timeout: QUICK_INPUT_TIMEOUT_MS });
    await fill(filter);
    let rows: QuickPickRow[] = [];
    // The list can still change after it first draws (the palette loads its
    // commands lazily the first time it opens), so move to the row, then
    // check it is the focused one before choosing it.
    for (let attempt = 0; attempt < QUICK_PICK_ATTEMPTS; attempt++) {
      await this.page.waitForTimeout(QUICK_INPUT_SETTLE_MS);
      // On a fresh window the palette can open after the first fill and
      // drop it, which shows every command unfiltered.
      if ((await box.inputValue()) !== filter) {
        await fill(filter);
        continue;
      }
      rows = await this.quickPickRows();
      const target = rows.find((row) => row.label === label);
      if (!target) {
        // Typing again makes a list that missed the filter apply it.
        await fill("");
        await fill(filter);
        continue;
      }
      const focused = rows.find((row) => row.focused)?.index ?? 0;
      const key = target.index > focused ? "ArrowDown" : "ArrowUp";
      for (let step = 0; step < Math.abs(target.index - focused); step++) {
        await this.page.keyboard.press(key);
      }
      const now = (await this.quickPickRows()).find((row) => row.focused);
      if (now?.label === label) {
        await this.page.keyboard.press("Enter");
        return;
      }
    }
    throw new Error(
      `the quick pick has no "${label}" for "${filter}" (rows: ${rows.map((row) => row.label).join(", ")})`
    );
  }

  /** The quick input's rendered rows, by list index (the DOM order can differ). */
  private quickPickRows(): Promise<QuickPickRow[]> {
    return this.quickInput.locator(".monaco-list-row").evaluateAll((rows) =>
      rows.map((row) => ({
        index: Number(row.getAttribute("data-index")),
        label: (row.querySelector(".label-name")?.textContent ?? "").trim(),
        focused: row.classList.contains("focused"),
      }))
    );
  }

  /** Runs a command through the Command Palette by its full label ("View: …"). */
  async runCommand(label: string): Promise<void> {
    await this.throughPalette(() => this.pick(label, `>${label}`));
  }

  /**
   * Opens the Command Palette and makes `picks`, from the start again if the
   * palette closes on the way: a webview that loads or takes focus can close
   * it. Nothing runs until the last pick's Enter, so a retry is safe.
   */
  private async throughPalette(picks: () => Promise<void>): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      await this.page.keyboard.press("F1");
      try {
        await picks();
        await this.quickInputClosed();
        return;
      } catch (error) {
        if (attempt === COMMAND_ATTEMPTS) throw error;
        await this.page.keyboard.press("Escape");
      }
    }
  }

  /**
   * Moves a view with View: Move View, e.g. ctrlyoke's to "New Side Bar
   * Entry", which puts its icon in the activity bar. The view's webview is
   * recreated, so look the dashboard up again afterwards.
   */
  async moveView(view: string, destination: string): Promise<void> {
    await this.throughPalette(async () => {
      await this.pick("View: Move View", ">View: Move View");
      await this.pick(view);
      await this.pick(destination);
    });
  }

  /**
   * Drags the primary side bar's sash until the side bar is `width` CSS px
   * wide; VS Code stops it where the editor area reaches its minimum width.
   * Returns the width it got.
   */
  async resizeSideBar(width: number): Promise<number> {
    const sideBar = this.page.locator(".part.sidebar");
    const box = await sideBar.boundingBox();
    if (!box) throw new Error("the primary side bar is not visible");
    const y = box.y + box.height / 2;
    await this.page.mouse.move(box.x + box.width, y);
    await this.page.mouse.down();
    await this.page.mouse.move(box.x + width, y, { steps: 10 });
    await this.page.mouse.up();
    const after = await sideBar.boundingBox();
    return after?.width ?? 0;
  }

  /** Shows or hides a workbench part through its View: Toggle … command. */
  async setPartVisible(part: WorkbenchPart, visible: boolean): Promise<void> {
    const element = this.page.locator(`.part.${part}`);
    const shown = async () =>
      (await element.count()) > 0 &&
      ((await element.first().boundingBox())?.width ?? 0) > 0;
    if ((await shown()) === visible) return;
    await this.runCommand(PART_TOGGLES[part]);
    await this.page.waitForFunction(
      ([selector, wanted]) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return (box?.width ?? 0) > 0 === wanted;
      },
      [`.part.${part}`, visible] as const
    );
  }

  /** Waits until no quick input (palette, picker) is open. */
  async quickInputClosed(): Promise<void> {
    await this.quickInput.waitFor({ state: "hidden" });
  }

  /**
   * Clears every notification toast. Clearing closes the "Reload and Enable
   * Extensions" notice too, without choosing its button: that would reload
   * the window mid-capture.
   */
  async dismissNotifications(): Promise<void> {
    const toast = this.page.locator(".notification-toast").first();
    // A toast that arrives while the command runs needs another pass.
    for (let attempt = 0; attempt < NOTIFICATION_ATTEMPTS; attempt++) {
      await this.runCommand("Notifications: Clear All Notifications");
      try {
        await toast.waitFor({ state: "hidden", timeout: 3_000 });
        return;
      } catch {
        // try again
      }
    }
    throw new Error("a notification toast would not clear");
  }

  /** Waits until a status bar item's text matches `pattern`. */
  async waitForStatusBarItem(
    pattern: RegExp,
    timeout = 180_000
  ): Promise<void> {
    await this.page
      .locator(".part.statusbar .statusbar-item")
      .filter({ hasText: pattern })
      .first()
      .waitFor({ timeout });
  }

  /**
   * Waits until the status bar and the activity bar's badges stop changing:
   * Git rescans and status items update for a while after a run, and every
   * theme of a still must show the same counts. A view's progress badge (a
   * spinner with no text, e.g. Git's while it scans) must have gone.
   */
  async waitForStableChrome(): Promise<void> {
    const read = () =>
      this.page.evaluate(() => {
        const progress = document.querySelector(
          ".part.activitybar .progress-badge"
        );
        if (progress && progress.getClientRects().length > 0) {
          return `progress ${Date.now()}`;
        }
        const statusBar =
          document.querySelector(".part.statusbar")?.textContent ?? "";
        const badges = [
          ...document.querySelectorAll(".part.activitybar .badge"),
        ].map((badge) => badge.outerHTML);
        return [statusBar, ...badges].join("|");
      });
    let previous = await read();
    let stableSince = Date.now();
    const deadline = Date.now() + CHROME_SETTLE_TIMEOUT_MS;
    while (Date.now() - stableSince < CHROME_STABLE_MS) {
      if (Date.now() > deadline) {
        throw new Error("the status bar and badges never stopped changing");
      }
      await this.page.waitForTimeout(250);
      const current = await read();
      if (current !== previous) {
        previous = current;
        stableSince = Date.now();
      }
    }
  }

  /**
   * Moves the pointer to an empty spot of the status bar, so no hover state,
   * tooltip or high-contrast hover outline shows.
   */
  async parkMouse(): Promise<void> {
    const spot = await this.page.evaluate(() => {
      const bar = document.querySelector(".part.statusbar");
      if (!bar) return undefined;
      const box = bar.getBoundingClientRect();
      for (let x = box.left + box.width / 2; x < box.right; x += 20) {
        const y = box.top + box.height / 2;
        const element = document.elementFromPoint(x, y);
        if (element && !element.closest(".statusbar-item")) return { x, y };
      }
      return undefined;
    });
    if (!spot) throw new Error("the status bar has no empty spot to park in");
    await this.page.mouse.move(spot.x, spot.y);
  }

  /** Waits until the workbench and the dashboard both render `theme`. */
  async waitForTheme(theme: ThemeName): Promise<void> {
    await this.page
      .locator(`.monaco-workbench.${THEMES[theme].workbenchClass}`)
      .waitFor({ timeout: THEME_TIMEOUT_MS });
    const dashboard = await this.dashboard();
    const bodyClass = THEMES[theme].bodyClass;
    await dashboard.waitForFunction(
      (wanted) =>
        wanted
          .split(" ")
          .every((name) => document.body.classList.contains(name)),
      bodyClass,
      { timeout: THEME_TIMEOUT_MS }
    );
  }

  /**
   * The ctrlyoke dashboard's frame inside its webview. Moving the view
   * recreates the webview, so look it up again after a move.
   */
  async dashboard(): Promise<Frame> {
    const deadline = Date.now() + DASHBOARD_TIMEOUT_MS;
    while (Date.now() < deadline) {
      for (const frame of this.page.frames()) {
        // A webview's content runs in a frame inside the iframe VS Code made
        // for it, whose URL names the extension and the purpose. VS Code
        // renames that frame from "pending-frame" to "active-frame" once it
        // loads, which Playwright doesn't see, so match the parent's URL.
        const parent = frame.parentFrame();
        if (!parent || frame.isDetached()) continue;
        const host = new URL(parent.url()).searchParams;
        if (
          host.get("extensionId") !== CTRLYOKE_EXTENSION_ID ||
          host.get("purpose") !== "webviewView"
        ) {
          continue;
        }
        const rendered = await frame
          .evaluate(() => !!document.getElementById("root")?.childElementCount)
          .catch(() => false);
        if (rendered) return frame;
      }
      await this.page.waitForTimeout(250);
    }
    throw new Error("the ctrlyoke dashboard never appeared in the workbench");
  }

  /** A CDP session of its own on the workbench page, e.g. for a recording (which detaches it). */
  newCDPSession(): Promise<CDPSession> {
    return this.page.context().newCDPSession(this.page);
  }

  /**
   * Moves the pointer to (`x`, `y`) over `durationMs`, drawing it: neither the
   * screencast nor a screenshot shows the system cursor. The drawn pointer
   * lives in the workbench page, above every webview, and ignores events.
   */
  async glideTo(x: number, y: number, durationMs = 600): Promise<void> {
    await this.page.evaluate(
      ([id, arrow]) => {
        if (document.getElementById(id)) return;
        // The workbench enforces Trusted Types, so no innerHTML.
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("width", "22");
        svg.setAttribute("height", "22");
        svg.setAttribute("viewBox", "0 0 22 22");
        const path = document.createElementNS(ns, "path");
        for (const [name, value] of Object.entries({
          d: arrow,
          fill: "#fff",
          stroke: "#111",
          "stroke-width": "1.4",
          "stroke-linejoin": "round",
        })) {
          path.setAttribute(name, value);
        }
        svg.append(path);
        const pointer = document.createElement("div");
        pointer.id = id;
        pointer.append(svg);
        Object.assign(pointer.style, {
          position: "fixed",
          left: "0px",
          top: "0px",
          width: "22px",
          height: "22px",
          zIndex: "2147483647",
          pointerEvents: "none",
        });
        document.body.append(pointer);
      },
      [POINTER_ID, POINTER_ARROW] as const
    );
    const from = this.pointer;
    const steps = Math.max(1, Math.round(durationMs / POINTER_STEP_MS));
    for (let step = 1; step <= steps; step++) {
      // Ease in and out, like a hand.
      const t = step / steps;
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const at = {
        x: from.x + (x - from.x) * eased,
        y: from.y + (y - from.y) * eased,
      };
      await this.page.mouse.move(at.x, at.y);
      await this.page.evaluate(
        ([id, left, top]) => {
          const pointer = document.getElementById(id);
          if (pointer)
            pointer.style.transform = `translate(${left}px, ${top}px)`;
        },
        [POINTER_ID, at.x, at.y] as const
      );
      await this.page.waitForTimeout(POINTER_STEP_MS);
    }
    this.pointer = { x, y };
  }

  /** Removes the pointer `glideTo` draws. */
  async hidePointer(): Promise<void> {
    await this.page.evaluate(
      (id) => document.getElementById(id)?.remove(),
      POINTER_ID
    );
  }

  /** Captures the emulated window, or `clip` of it, to a PNG. */
  async screenshot(file: string, clip?: Clip): Promise<void> {
    const { data } = await this.cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
      ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
    });
    writeFileSync(file, Buffer.from(data, "base64"));
  }

  /** Drops the emulated size and detaches; the window stays open. */
  async close(): Promise<void> {
    await this.cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
    await this.browser.close();
  }
}
