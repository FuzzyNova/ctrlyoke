/**
 * Shot list #1: one dashboard, six harnesses. The same three-step rate-limiter
 * workflow (plan, implement, review) replayed from a recording on each harness,
 * finished, with the output on the implement step's first edit and the
 * harness's name in the picker. Landing page `HarnessDeck.astro` and
 * docs/harnesses/*.md.
 *
 * Replay arms one run per host, so each harness is its own stage.
 */
import type { Page } from "playwright";
import {
  expandAllDiffs,
  loadWorkflow,
  resetPageScroll,
  waitForDashboard,
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import { findRunFixture } from "../lib/runs.ts";
import type { Shot, Stage } from "../lib/shot.ts";
import { stepCount } from "./hero.capture.ts";

const VIEWPORT = { width: 1200, height: 800 };
const STEP_COUNT = 3;
/** Replay at speed 0 jumps each step to its end state. */
const RUN_TIMEOUT_MS = 3 * 60_000;
/** Space left above the first edit, so the line before it shows. */
const EDIT_MARGIN_PX = 40;
/** The output's sticky step header, above the scrolled content. */
const HEADER_PX = 70;
/** How long the model list gets to arrive before the warning is removed. */
const MODEL_LIST_WAIT_MS = 8_000;

/** Harness id (the fixture's suffix) to the file written, in card order. */
const HARNESSES = ["claude", "codex", "copilot", "opencode", "qwen", "agy"];

/** What replay names the workflow's file: the recorded name, slugged. */
function workflowFile(harness: string): string {
  return `${WORKFLOWS_DIR}/rate-limiter-middleware-${harness}.ctrlyoke.json`;
}

/** Runs the replayed workflow and shows its implement step's first edit. */
async function finishedRun(page: Page, harness: string): Promise<void> {
  await waitForDashboard(page);
  await loadWorkflow(page, workflowFile(harness));
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  const status = stepCount(page);
  await status
    .getByText(new RegExp(`^\\d+/${STEP_COUNT} done$`))
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  await status
    .getByText(`${STEP_COUNT} steps`, { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  await expandAllDiffs(page);
  await hideModelWarning(page);
  await showFirstEdit(page);
}

/**
 * The Model field warns that the run's model isn't available until the
 * harness's model list arrives. OpenCode's arrives; Antigravity's never does
 * without its CLI signed in, so the row is removed from the page. Nothing else
 * on the card depends on it.
 */
async function hideModelWarning(page: Page): Promise<void> {
  const warning = page.getByText(/^Model ".*" is not available for /);
  try {
    await warning.waitFor({ state: "hidden", timeout: MODEL_LIST_WAIT_MS });
  } catch {
    await warning.evaluate((element) => {
      // The warning's row (icon and text), not the field's whole wrapper.
      let row: Element = element;
      while (
        row.parentElement &&
        !row.parentElement.querySelector("button, select, [role=combobox]")
      ) {
        row = row.parentElement;
      }
      row.remove();
    });
  }
}

/**
 * The plan step only proposes a design, so the first source-file edit is
 * the implement step's. The output follows a run's end and ignores scrollTop, so wheel it
 * until that edit sits EDIT_MARGIN_PX below the pane's top.
 */
async function showFirstEdit(page: Page): Promise<void> {
  const output = page.getByRole("region", { name: "Output", exact: true });
  const edits = output.getByText("Edited", { exact: true });
  // Not the README.md edit, which Antigravity makes first.
  await edits.first().waitFor();
  const files = await edits.evaluateAll((labels) =>
    labels.map((label) => label.parentElement?.textContent ?? "")
  );
  const index = files.findIndex((text) => !text.includes("README.md"));
  if (index < 0) throw new Error("the run has no source-file edit");
  const edit = edits.nth(index);
  const pane = await output.boundingBox();
  if (!pane) throw new Error("the output pane is not visible");
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  for (let attempt = 0; attempt < 120; attempt++) {
    const box = (await edit.count()) > 0 ? await edit.boundingBox() : null;
    const offset = box ? box.y - pane.y - EDIT_MARGIN_PX - HEADER_PX : null;
    if (offset !== null && Math.abs(offset) <= 6) {
      await resetPageScroll(page);
      await page.mouse.move(0, 0);
      await waitForStableBox(edit);
      return;
    }
    // Not rendered yet: go up. Otherwise step by the distance left.
    await page.mouse.wheel(0, offset === null ? -1500 : offset);
    await page.waitForTimeout(120);
  }
  throw new Error("never scrolled the first edit into place");
}

function stage(harness: string): Stage {
  const run = findRunFixture(`rate-limiter-${harness}`);
  return {
    startTag: run.startTag,
    host: { replay: { bundleDir: run.bundleDir, speed: 0 } },
    stills: [
      {
        file: `rate-limiter-${harness}-2400x1600.png`,
        viewport: VIEWPORT,
        setup: (page) => finishedRun(page, harness),
      },
    ],
  };
}

export const harnessDeck: Shot = {
  id: "harness-deck",
  description:
    "#1 One dashboard, six harnesses: the rate-limiter run on each (landing deck, docs/harnesses)",
  stages: HARNESSES.map(stage),
};
