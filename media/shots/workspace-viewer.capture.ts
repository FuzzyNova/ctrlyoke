/**
 * Shot list #10: the hosted dashboard's workspace viewer on demo-app.
 *
 * Landing set (2560x1600): the hero run's changes left uncommitted as an agent
 * would leave them. The editor with the language server's references, and
 * Source Control reviewing the diff before a commit. Landing page, "Your
 * project, in any browser".
 *
 * Docs set (docs/guide/workspace-viewer.md and source-control.md, 1600x1000
 * viewport): the Explorer with references, the editor menu, the Search pane,
 * Source Control with a diff, and a commit opened from History. README.md
 * links `workspace-viewer-source-control-1600x1000.png` by URL, so that one
 * keeps its name and size and is scaled down from the 2× capture.
 */
import type { Locator, Page } from "playwright";
import {
  editorWord,
  openWorkspaceFile,
  waitForDashboard,
  waitForStableBox,
} from "../lib/dashboard.ts";
import type { Shot, Still } from "../lib/shot.ts";

const VIEWPORT = { width: 1280, height: 800 };
const DOCS_VIEWPORT = { width: 1600, height: 1000 };
const LANGUAGE_SERVER_TIMEOUT_MS = 60_000;
/** hero-end's own commit message for these changes. */
const COMMIT_MESSAGE =
  "feat(notes): add search, pagination, tags, and PATCH endpoint";
const SEARCH_QUERY = "normalizeTag";
/** The changed file whose diff Source Control shows selected. */
const SOURCE_CONTROL_FILE = "README.md";

function still(
  file: string,
  setup: Still["setup"],
  extra: Partial<Still> = {}
): Still {
  return { file, viewport: VIEWPORT, setup, ...extra };
}

function docsStill(
  file: string,
  setup: Still["setup"],
  extra: Partial<Still> = {}
): Still {
  return { file, viewport: DOCS_VIEWPORT, setup, ...extra };
}

async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
}

/** notesStore.ts in the editor, with its folder shown alongside its siblings. */
async function openStore(page: Page): Promise<Locator> {
  const editor = await openWorkspaceFile(page, "src/store/notesStore.ts");
  // Show the store's folder alongside its siblings, not alone in it.
  await page.getByRole("button", { name: "Go to parent directory" }).click();
  await page.getByRole("button", { name: /^routes\/, / }).waitFor();
  return editor;
}

/**
 * Right-clicks `normalizeTag`'s declaration until the menu lists the symbol
 * actions, which it does only once the TypeScript server has reported what it
 * can do, which takes a while on a fresh host. Leaves the menu open.
 */
async function openSymbolMenu(page: Page, editor: Locator): Promise<void> {
  const symbol = await editorWord(
    editor,
    "export function normalizeTag(",
    "normalizeTag"
  );
  const references = page.getByRole("menuitem", {
    name: "Find All References",
  });
  const deadline = Date.now() + LANGUAGE_SERVER_TIMEOUT_MS;
  for (;;) {
    await page.mouse.click(symbol.x, symbol.y, { button: "right" });
    await page.waitForTimeout(500);
    if (await references.isEnabled().catch(() => false)) return;
    if (Date.now() > deadline) {
      throw new Error("the language server never offered references");
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(1000);
  }
}

/** Runs Find All References on `normalizeTag` and waits for its panel. */
async function showReferences(page: Page, editor: Locator): Promise<void> {
  await openSymbolMenu(page, editor);
  await page.getByRole("menuitem", { name: "Find All References" }).click();
  await page
    .getByText(/^\d+ results in \d+ files$/)
    .waitFor({ timeout: LANGUAGE_SERVER_TIMEOUT_MS });
  // The right-click left the editor's own cursor in the symbol.
  await blur(page);
}

async function openSourceControl(page: Page): Promise<void> {
  await waitForDashboard(page);
  await page.getByRole("button", { name: "Files and changes" }).click();
  await page.getByRole("tab", { name: "Source Control" }).click();
  // The History graph loads after the file lists; until then it reads "detached".
  await page.getByText("chore: scaffold Notes API baseline").waitFor();
}

export const workspaceViewer: Shot = {
  id: "workspace-viewer",
  description:
    "#10 Workspace viewer: references, editor menu, search, diffs to commit (landing, docs)",
  stages: [
    {
      startTag: "hero-start",
      changesFrom: "hero-end",
      stills: [
        still("workspace-viewer-references-2560x1600.png", async (page) => {
          await showReferences(page, await openStore(page));
        }),
        docsStill(
          "workspace-viewer-explorer-references-3200x2000.png",
          async (page) => {
            await showReferences(page, await openStore(page));
          }
        ),
        docsStill(
          "workspace-viewer-editor-menu-3200x2000.png",
          async (page) => {
            await openSymbolMenu(page, await openStore(page));
          }
        ),
        docsStill("workspace-viewer-search-3200x1040.png", async (page) => {
          await waitForDashboard(page);
          await page.getByRole("button", { name: "Files and changes" }).click();
          await page.getByRole("tab", { name: "Search" }).click();
          await page
            .getByRole("searchbox", { name: "Search workspace" })
            .fill(SEARCH_QUERY);
          await page
            .getByLabel(/^Open .* at line \d+$/)
            .first()
            .waitFor();
          await page
            .getByLabel("Still searching")
            .waitFor({ state: "hidden", timeout: 60_000 });
          await blur(page);
          return { x: 0, y: 0, width: 1600, height: 520 };
        }),
        docsStill(
          "workspace-viewer-source-control-1600x1000.png",
          async (page) => {
            await openSourceControl(page);
            await page
              .getByTitle(new RegExp(`${SOURCE_CONTROL_FILE}$`))
              .click();
            await page.getByText("Hide diff").waitFor();
            await blur(page);
          },
          { downscaleTo: DOCS_VIEWPORT }
        ),
        still("workspace-viewer-commit-2560x1600.png", async (page) => {
          await openSourceControl(page);
          await page.getByRole("button", { name: "Stage All" }).click();
          await page.getByText("Staged (5)").waitFor();
          await page.getByTitle("src/routes/notes.ts").click();
          await page.getByText("Hide diff").waitFor();
          await page
            .getByRole("textbox", { name: "Commit message" })
            .fill(COMMIT_MESSAGE);
          await blur(page);
        }),
      ],
    },
    {
      // The hero run's commit is the newest entry in History, as it would be
      // after the agent commits.
      startTag: "hero-end",
      changesFrom: "hero-end",
      stills: [
        docsStill(
          "workspace-viewer-commit-diff-3200x2000.png",
          async (page) => {
            await openSourceControl(page);
            await page
              .getByRole("button", { name: COMMIT_MESSAGE })
              .first()
              .click();
            await page.getByText(/^Commit [0-9a-f]{7}$/).waitFor();
            await waitForStableBox(page.getByText("Hide diff").first());
            await blur(page);
          }
        ),
      ],
    },
  ],
};
