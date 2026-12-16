import { pathToFileURL } from "node:url";
import type { Frame, Locator, Page } from "playwright";
import type { Clip } from "./shot.ts";
import type { Point } from "./timeline.ts";

export const WORKFLOWS_DIR = ".ctrlyoke/workflows";

/**
 * The dashboard as a hosted page, or as the frame inside the VS Code panel's
 * webview (lib/workbench.ts). Helpers that only find and click elements take
 * either.
 */
export type DashboardPage = Page | Frame;

const STARTUP_TIMEOUT_MS = 30_000;

/** Waits until the startup overlay is gone and the dashboard takes input. */
export async function waitForDashboard(page: DashboardPage): Promise<void> {
  // In every layout; Toggle workflow properties only shows below wide ones.
  await page.getByRole("button", { name: "Open workflow menu" }).waitFor();
  await page
    .getByLabel("Loading ctrlyoke…")
    .waitFor({ state: "hidden", timeout: STARTUP_TIMEOUT_MS });
}

/** Loads a workspace-relative workflow file through the Load Workflow File dialog. */
export async function loadWorkflow(
  page: Page,
  relativePath: string
): Promise<void> {
  await waitForDashboard(page);
  await page.getByRole("button", { name: "Open workflow menu" }).click();
  await page.getByRole("option", { name: "Load from File..." }).click();
  await page
    .getByPlaceholder("path/to/workflow.ctrlyoke.yaml")
    .fill(relativePath);
  await page.getByRole("button", { name: "Load File" }).click();
  await page.getByText("Load Workflow File").waitFor({ state: "hidden" });
}

/** Opens the Workflow Properties drawer on a tab and returns the drawer. */
export async function openWorkflowProperties(
  page: Page,
  tab: string
): Promise<Locator> {
  await page
    .getByRole("button", { name: "Toggle workflow properties" })
    .click();
  const drawer = page.getByRole("region", { name: "Workflow Properties" });
  // The drawer slides in from below. Clicking a tab mid-slide makes Playwright
  // scroll the body to reach it, and that scroll outlasts the animation.
  await waitForStableBox(drawer);
  await drawer.getByRole("tab", { name: tab, exact: true }).click();
  return drawer;
}

/**
 * Scrolls the largest scrollable area inside `container` to the bottom, again
 * until its content stops growing. A mouse wheel would chain into the page
 * once that area hits its end.
 */
export async function scrollToEnd(container: Locator): Promise<void> {
  let previousHeight = -1;
  for (let attempt = 0; attempt < 50; attempt++) {
    const height = await container.evaluate((root) => {
      let best: Element | undefined;
      let bestOverflow = 0;
      for (const el of root.querySelectorAll("*")) {
        const overflow = el.scrollHeight - el.clientHeight;
        if (
          overflow > bestOverflow &&
          /(auto|scroll)/.test(getComputedStyle(el).overflowY)
        ) {
          best = el;
          bestOverflow = overflow;
        }
      }
      if (!best) return 0;
      best.scrollTop = best.scrollHeight;
      return best.scrollHeight;
    });
    if (height > 0 && height === previousHeight) return;
    previousHeight = height;
    await container.page().waitForTimeout(150);
  }
  throw new Error("scrollable content never settled");
}

/**
 * Scrolls the document back to the top. The dashboard never scrolls its
 * document, but automation can: loading a workflow through the Load Workflow
 * File dialog leaves the body scrolled with the heading row off-screen.
 */
export async function resetPageScroll(page: DashboardPage): Promise<void> {
  await page.evaluate(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  });
}

/** Waits until an element stops moving, e.g. after a panel's open animation. */
export async function waitForStableBox(element: Locator): Promise<void> {
  let previous = "";
  for (let attempt = 0; attempt < 50; attempt++) {
    const box = await element.boundingBox();
    const current = box ? JSON.stringify(box) : "";
    if (current && current === previous) return;
    previous = current;
    await element.page().waitForTimeout(100);
  }
  throw new Error("element never stopped moving");
}

/**
 * The full-width strip the element spans vertically. Side-panel crops use it
 * so the panel's own 1px border stays in, and the dashboard's narrow-layout
 * toolbar below the panel stays out.
 */
export async function stripFrom(page: Page, element: Locator): Promise<Clip> {
  const box = await element.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error("element is not visible");
  return {
    x: 0,
    y: box.y,
    width: viewport.width,
    height: box.height,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Opens a workspace file in the workspace viewer the way a person would:
 * Files and changes, then each folder and the file in the Explorer.
 * Returns the viewer's file editor once it shows the file.
 */
export async function openWorkspaceFile(
  page: Page,
  relativePath: string
): Promise<Locator> {
  await waitForDashboard(page);
  await page.getByRole("button", { name: "Files and changes" }).click();
  const parts = relativePath.split("/");
  for (const [index, part] of parts.entries()) {
    const isFolder = index < parts.length - 1;
    // Explorer rows are named "<name>[/], <path>, modified <date>".
    await page
      .getByRole("button", {
        name: new RegExp(`^${escapeRegExp(part)}${isFolder ? "/" : ""}, `),
      })
      .click();
  }
  const editor = page.getByRole("textbox", { name: "File editor" });
  await editor.waitFor();
  return editor;
}

/**
 * The middle of the first occurrence of `word` on the CodeMirror line that
 * contains `lineText`, to hover or right-click a symbol. The line must be
 * rendered: CodeMirror only draws what is in view.
 */
export async function editorWord(
  editor: Locator,
  lineText: string,
  word: string
): Promise<Point> {
  const found = await editor.evaluate(
    (content, [wantedLine, wantedWord]) => {
      const line = [...content.querySelectorAll(":scope > .cm-line")].find(
        (candidate) => candidate.textContent?.includes(wantedLine)
      );
      if (!line) return undefined;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const index = node.textContent?.indexOf(wantedWord) ?? -1;
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + wantedWord.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      return undefined;
    },
    [lineText, word] as const
  );
  if (!found) {
    throw new Error(
      `the editor shows no "${word}" on a line with "${lineText}"`
    );
  }
  return found;
}

/**
 * Where a CodeMirror line starts and ends on screen, to click the caret there
 * or drag a selection. `editor` is the editor's textbox; `line` is a 1-based
 * line number or text the line contains. A wrapped line ends on its last row.
 */
export async function editorLine(
  editor: Locator,
  line: number | string
): Promise<{ start: Point; end: Point }> {
  const found = await editor.evaluate((content, wanted) => {
    const lines = [...content.querySelectorAll(":scope > .cm-line")];
    let element: Element | undefined;
    if (typeof wanted === "string") {
      element = lines.find((candidate) =>
        candidate.textContent?.includes(wanted)
      );
    } else {
      // Line numbers live in the gutter; match its row to a content line.
      const number = [
        ...(content
          .closest(".cm-editor")
          ?.querySelectorAll(".cm-lineNumbers .cm-gutterElement") ?? []),
      ].find((gutter) => gutter.textContent === String(wanted));
      const top = number?.getBoundingClientRect().top;
      element =
        top === undefined
          ? undefined
          : lines.find(
              (candidate) =>
                Math.abs(candidate.getBoundingClientRect().top - top) < 2
            );
    }
    if (!element) return undefined;
    const range = document.createRange();
    range.selectNodeContents(element);
    const rows = [...range.getClientRects()];
    const box = element.getBoundingClientRect();
    const first = rows[0] ?? box;
    const last = rows[rows.length - 1] ?? box;
    return {
      start: { x: box.left + 1, y: first.top + first.height / 2 },
      end: { x: last.right + 1, y: last.top + last.height / 2 },
    };
  }, line);
  if (!found)
    throw new Error(`the editor shows no line ${JSON.stringify(line)}`);
  return found;
}

/**
 * Scrolls a CodeMirror editor so `line` (1-based) sits `margin` lines below
 * its top. CodeMirror only draws the lines in view, so a line further down
 * can't be found to scroll to; this steps by the rendered line height until
 * the line's gutter number is at the wanted place. Unwrapped lines assumed.
 */
export async function scrollEditorToLine(
  editor: Locator,
  line: number,
  margin = 2
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const done = await editor.evaluate(
      (content, [wanted, linesAbove]) => {
        const scroller = content.closest(".cm-scroller");
        const first = content.querySelector(":scope > .cm-line");
        if (!scroller || !first) throw new Error("the editor has no lines");
        const lineHeight = first.getBoundingClientRect().height;
        const number = [
          ...(content
            .closest(".cm-editor")
            ?.querySelectorAll(".cm-lineNumbers .cm-gutterElement") ?? []),
        ].find((gutter) => gutter.textContent === String(wanted));
        const top = scroller.getBoundingClientRect().top;
        const target = top + linesAbove * lineHeight;
        if (number) {
          const offset = number.getBoundingClientRect().top - target;
          if (Math.abs(offset) < 2) return true;
          scroller.scrollTop += offset;
          return false;
        }
        scroller.scrollTop = (wanted - 1 - linesAbove) * lineHeight;
        return false;
      },
      [line, margin] as const
    );
    if (done) return;
    // Let CodeMirror draw the lines it has scrolled to.
    await editor.page().waitForTimeout(150);
  }
  throw new Error(`the editor never scrolled to line ${line}`);
}

/**
 * Pastes an image into a CodeMirror editor the way Ctrl/Cmd+V does: a paste
 * event carrying a PNG. The image is `htmlFile`'s `.window` element rendered
 * at 2× in a page of its own, so the picture is part of the source tree, not
 * a binary.
 */
export async function pasteRenderedImage(
  page: Page,
  editor: Locator,
  htmlFile: string
): Promise<void> {
  const browser = page.context().browser();
  if (!browser) throw new Error("the page has no browser to render in");
  const renderer = await browser.newPage({ deviceScaleFactor: 2 });
  let png: Buffer;
  try {
    await renderer.goto(pathToFileURL(htmlFile).href);
    png = await renderer
      .locator(".window")
      .screenshot({ omitBackground: true });
  } finally {
    await renderer.close();
  }
  const chips = editor.getByTitle(/pasted-image-/);
  const before = await chips.count();
  await editor.evaluate((content, base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    content.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      })
    );
  }, png.toString("base64"));
  // The chip replaces a placeholder once the host has saved the image.
  await chips.nth(before).waitFor();
}

/**
 * Makes every diff in the output show expanded, including ones that arrive
 * later: diffs start collapsed, a per-tab preference a fresh page can't be
 * seeded with. The toggle appears with the first output and reads "Collapse
 * all diffs" until a collapsed diff exists, so it may take a Collapse first;
 * either click sets the preference for diffs to come.
 */
export async function expandAllDiffs(page: Page): Promise<void> {
  const header = page.getByRole("region", { name: "Output", exact: true });
  const expand = header.getByRole("button", {
    name: "Expand all diffs",
    exact: true,
  });
  const collapse = header.getByRole("button", {
    name: "Collapse all diffs",
    exact: true,
  });
  await expand.or(collapse).waitFor();
  if (await collapse.isVisible()) await collapse.click();
  await expand.click();
  await collapse.waitFor();
}
