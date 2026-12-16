import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { setTheme } from "./devHost.ts";
import { encodeCutGif } from "./encode.ts";
import { WORK_DIR } from "./paths.ts";
import { Recorder } from "./recorder.ts";
import type {
  AnyStill,
  CaptureOptions,
  Composite,
  Stage,
  Still,
  WorkbenchClip,
  WorkbenchStill,
} from "./shot.ts";
import { DEFAULT_THEME, THEMES } from "./themes.ts";
import { Workbench } from "./workbench.ts";

const DEVICE_SCALE_FACTOR = 2;
/** Part stills wait here until their composite is built. */
const PARTS_DIR = path.join(WORK_DIR, "parts");
/** A clip's raw recording and its marks, kept for a look after the GIF is cut. */
const CLIPS_DIR = path.join(WORK_DIR, "clips");

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const header = readFileSync(file).subarray(16, 24);
  return { width: header.readUInt32BE(0), height: header.readUInt32BE(4) };
}

/** Width and height from a GIF's logical screen descriptor. */
function gifSize(file: string): { width: number; height: number } {
  const header = readFileSync(file).subarray(6, 10);
  return { width: header.readUInt16LE(0), height: header.readUInt16LE(2) };
}

export function checkSize(name: string, file: string): void {
  const match = /-(\d+)x(\d+)\.(png|gif)$/.exec(name);
  if (!match) return;
  const { width, height } = match[3] === "gif" ? gifSize(file) : pngSize(file);
  if (width !== Number(match[1]) || height !== Number(match[2])) {
    throw new Error(
      `${name} came out ${width}x${height}. Fix the shot, or rename the file and its references if the new size is intended.`
    );
  }
}

/** Rewrites a PNG at `size` pixels, scaled by Chromium at 1× so the result is exact. */
async function downscale(
  browser: Browser,
  file: string,
  size: { width: number; height: number }
): Promise<void> {
  const data = readFileSync(file).toString("base64");
  const page = await browser.newPage({
    viewport: size,
    deviceScaleFactor: 1,
  });
  try {
    await page.setContent(
      `<body style="margin:0"><img src="data:image/png;base64,${data}" width="${size.width}" height="${size.height}" style="display:block"></body>`
    );
    await page.locator("img").evaluate((img: HTMLImageElement) => img.decode());
    await page.screenshot({ path: file });
  } finally {
    await page.close();
  }
}

async function captureStill(
  browser: Browser,
  url: string,
  still: Still,
  outDir: string,
  now: string | undefined
): Promise<void> {
  const context = await browser.newContext({
    viewport: still.viewport,
    deviceScaleFactor: still.scale ?? DEVICE_SCALE_FACTOR,
    colorScheme: THEMES[still.theme ?? DEFAULT_THEME].colorScheme,
  });
  try {
    // Fixes Date.now() only; timers keep running, so the dashboard does too.
    if (now) await context.clock.setFixedTime(now);
    const page = await context.newPage();
    await page.goto(url);
    const target = await still.setup(page);
    // Park the pointer so no hover state or high-contrast hover outline shows.
    await page.mouse.move(0, 0);
    // The dashboard never scrolls its document; a scrolled body means the
    // automation pushed the layout somewhere a user can't reach.
    const bodyScroll = await page.evaluate(
      () => document.body.scrollTop + document.documentElement.scrollTop
    );
    if (bodyScroll) {
      throw new Error(
        `${still.file}: the page body is scrolled by ${bodyScroll}px`
      );
    }
    const file = path.join(still.part ? PARTS_DIR : outDir, still.file);
    const options = {
      path: file,
      animations: "disabled",
      caret: "hide",
    } as const;
    if (!target) await page.screenshot(options);
    else if ("screenshot" in target) await target.screenshot(options);
    else await page.screenshot({ ...options, clip: target });
    await finishStill(browser, still, file);
  } catch (error) {
    throw new Error(
      `${still.file} failed: ${error instanceof Error ? error.message : error}`
    );
  } finally {
    await still.teardown?.();
    await context.close();
  }
}

/** The size check and downscale every still gets once its PNG is written. */
async function finishStill(
  browser: Browser,
  still: AnyStill,
  file: string
): Promise<void> {
  if (still.downscaleTo) await downscale(browser, file, still.downscaleTo);
  if (!still.part) checkSize(still.file, file);
  console.log(`captured ${still.file}${still.part ? " (part)" : ""}`);
}

/** Captures a still of the host's VS Code window through the stage's one workbench connection. */
async function captureWorkbenchStill(
  browser: Browser,
  workbench: Workbench,
  still: WorkbenchStill,
  outDir: string
): Promise<void> {
  try {
    await workbench.resize({
      ...still.viewport,
      scale: still.scale ?? DEVICE_SCALE_FACTOR,
    });
    await workbench.waitForTheme(still.theme ?? DEFAULT_THEME);
    const clip = await still.setup(workbench);
    await workbench.dismissNotifications();
    await workbench.parkMouse();
    await workbench.waitForStableChrome();
    const file = path.join(still.part ? PARTS_DIR : outDir, still.file);
    await workbench.screenshot(file, clip ?? undefined);
    await finishStill(browser, still, file);
  } catch (error) {
    throw new Error(
      `${still.file} failed: ${error instanceof Error ? error.message : error}`
    );
  } finally {
    await still.teardown?.();
  }
}

/**
 * Records a clip of the host's VS Code window from the screencast, cuts it
 * into the clip's segments and writes the GIF.
 */
async function captureWorkbenchClip(
  workbench: Workbench,
  clip: WorkbenchClip,
  outDir: string
): Promise<void> {
  const scale = clip.scale ?? 1;
  const name = path.basename(clip.file, path.extname(clip.file));
  const dir = path.join(CLIPS_DIR, name);
  mkdirSync(dir, { recursive: true });
  try {
    await workbench.resize({ ...clip.viewport, scale });
    await workbench.waitForTheme(DEFAULT_THEME);
    await clip.setup(workbench);
    await workbench.dismissNotifications();
    await workbench.parkMouse();
    await workbench.waitForStableChrome();
    const recorder = await Recorder.start(
      await workbench.newCDPSession(),
      clip.viewport,
      path.join(dir, "frames"),
      scale
    );
    const marks: Record<string, number> = { start: 0 };
    const raw = path.join(dir, "raw.mp4");
    try {
      await clip.record(workbench, (mark) => {
        marks[mark] = recorder.now();
      });
    } finally {
      marks.end = await recorder.stop(raw);
      writeFileSync(
        path.join(dir, "marks.json"),
        `${JSON.stringify(marks, null, 2)}\n`
      );
    }
    const segments = clip.segments.map(({ from, to, rate, fps }) => {
      const start = marks[from];
      const end = marks[to];
      if (start === undefined || end === undefined || end <= start) {
        throw new Error(
          `segment ${from}..${to} has no span (marks: ${JSON.stringify(marks)})`
        );
      }
      return { start, end, rate, fps };
    });
    const file = path.join(outDir, clip.file);
    encodeCutGif(raw, file, segments, clip.gif);
    checkSize(clip.file, file);
  } catch (error) {
    throw new Error(
      `${clip.file} failed: ${error instanceof Error ? error.message : error}`
    );
  }
}

/** Captures a stage's stills named in `files` from the hosted dashboard at `url`, or from the window. */
export async function captureStage(
  stage: Stage,
  url: string,
  files: Set<string>,
  { outDir }: CaptureOptions
): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  mkdirSync(PARTS_DIR, { recursive: true });
  const browser = await chromium.launch();
  let workbench: Workbench | undefined;
  let theme = DEFAULT_THEME;
  try {
    for (const still of stage.stills.filter((candidate) =>
      files.has(candidate.file)
    )) {
      const wanted = still.theme ?? DEFAULT_THEME;
      if (wanted !== theme) {
        await setTheme(url, wanted);
        theme = wanted;
      }
      if (still.workbench) {
        workbench ??= await Workbench.connect();
        await captureWorkbenchStill(browser, workbench, still, outDir);
      } else {
        await captureStill(browser, url, still, outDir, stage.now);
      }
    }
    for (const clip of (stage.clips ?? []).filter((candidate) =>
      files.has(candidate.file)
    )) {
      if (theme !== DEFAULT_THEME) {
        await setTheme(url, DEFAULT_THEME);
        theme = DEFAULT_THEME;
      }
      workbench ??= await Workbench.connect();
      await captureWorkbenchClip(workbench, clip, outDir);
    }
  } finally {
    await workbench?.close();
    await browser.close();
  }
}

/** Joins a composite's part stills left to right, top-aligned, at their pixel size. */
export async function compose(
  composite: Composite,
  { outDir }: CaptureOptions
): Promise<void> {
  const parts = composite.parts.map((part) => {
    const file = path.join(PARTS_DIR, part);
    return { ...pngSize(file), data: readFileSync(file).toString("base64") };
  });
  const width = parts.reduce((sum, part) => sum + part.width, 0);
  const height = Math.max(...parts.map((part) => part.height));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    const images = parts
      .map(
        (part) =>
          `<img src="data:image/png;base64,${part.data}" width="${part.width}" height="${part.height}">`
      )
      .join("");
    await page.setContent(
      `<body style="margin:0;display:flex;align-items:flex-start;background:transparent">${images}</body>`
    );
    const file = path.join(outDir, composite.file);
    await page.screenshot({ path: file, omitBackground: true });
    checkSize(composite.file, file);
    console.log(`composed ${composite.file}`);
  } finally {
    await browser.close();
  }
}
