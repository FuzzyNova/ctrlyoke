/**
 * Workflow docs: the script step editor and a failing end condition that
 * retries (workflows/script-steps.md), an appended step (workflows/
 * dynamic-workflows.md) and the external roots approval prompt
 * (workflows/permissions.md). Each runs a demo-app `docs-*` workflow. The
 * live ones use OpenCode's free model, so no sign-in is needed.
 */
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { ensureDemoAppDependencies } from "../lib/demoApp.ts";
import {
  loadWorkflow,
  resetPageScroll,
  waitForDashboard,
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import { findRunFixture } from "../lib/runs.ts";
import type { Clip, Shot, Still } from "../lib/shot.ts";
import { openHeroRun } from "./hero-run.ts";
import { blur } from "./history.capture.ts";

const hero = findRunFixture("hero");

const SCRIPT_WORKFLOW = `${WORKFLOWS_DIR}/docs-script.ctrlyoke.yaml`;
const DYNAMIC_WORKFLOW = `${WORKFLOWS_DIR}/docs-dynamic.ctrlyoke.yaml`;
const ROOTS_WORKFLOW = `${WORKFLOWS_DIR}/docs-external-roots.ctrlyoke.yaml`;
/** docs-gate.cjs fails the first time it runs, and leaves this marker for the retry. */
const GATE_MARKER = path.join(os.tmpdir(), "ctrlyoke-docs-gate-attempted");
const LIVE_RUN_TIMEOUT_MS = 5 * 60_000;

const END_CONDITION_CROP_HEIGHT = 362;
const WIDE = { width: 1280, height: 800 };

function boxOf(element: Locator): Promise<Clip> {
  return element.boundingBox().then((box) => {
    if (!box) throw new Error("element is not visible");
    return box;
  });
}

function still(
  file: string,
  viewport: Still["viewport"],
  setup: Still["setup"]
): Still {
  return { file, viewport, setup };
}

/** Selects a step in the steps panel by its name. */
async function selectStep(page: Page, name: string): Promise<void> {
  await page
    .getByTestId("prompts-panel")
    .getByText(name, { exact: true })
    .first()
    .click();
}

async function scriptStepEditor(page: Page): Promise<Locator> {
  await loadWorkflow(page, SCRIPT_WORKFLOW);
  await page.getByRole("button", { name: "Collapse output" }).click();
  await selectStep(page, "Tests pass");
  await page.getByText("Editing: Tests pass").waitFor();
  await blur(page);
  await resetPageScroll(page);
  const editor = page.getByTestId("editor-panel");
  await waitForStableBox(editor);
  return editor;
}

async function endConditionRetry(page: Page): Promise<Clip> {
  rmSync(GATE_MARKER, { force: true });
  await loadWorkflow(page, SCRIPT_WORKFLOW);
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  const output = page.getByTestId("output-panel");
  const retrying = output.getByText(/Retrying Prompt 1/).first();
  await retrying.waitFor({ timeout: LIVE_RUN_TIMEOUT_MS });
  // The run goes on streaming; measure at once.
  const panel = await boxOf(output);
  // A fixed height ending on the retry line: the reply above it varies in length.
  const last = await boxOf(retrying);
  const height = END_CONDITION_CROP_HEIGHT;
  return {
    x: panel.x,
    y: Math.round(last.y + last.height + 8 - height),
    width: panel.width,
    height,
  };
}

async function dynamicAppend(page: Page): Promise<void> {
  // The run's first step is `npm test`.
  ensureDemoAppDependencies();
  await loadWorkflow(page, DYNAMIC_WORKFLOW);
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  await page
    .getByText(/Appended 1 step/)
    .first()
    .waitFor({ timeout: LIVE_RUN_TIMEOUT_MS });
  // The appended step runs, then the final step's second pass appends nothing.
  await page
    .getByText(/^completed$/i)
    .first()
    .waitFor({ timeout: LIVE_RUN_TIMEOUT_MS });
  await blur(page);
  // Wheel up to the first pass: its workflow_status table, then the append
  // right below it. The pane follows the run's end, so it can't be set directly.
  const output = page.getByTestId("output-panel");
  const appended = output.getByText(/Appended 1 step/).first();
  const panel = await boxOf(output);
  await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height / 2);
  for (let tick = 0; (await boxOf(appended)).y < panel.y + 300; tick++) {
    if (tick === 100) throw new Error("the append never scrolled into view");
    await page.mouse.wheel(0, -60);
    await page.waitForTimeout(50);
  }
  await resetPageScroll(page);
  await page.waitForTimeout(500);
}

/** The approval prompt for a workflow's two external roots, one unticked. */
async function externalRootsApproval(page: Page): Promise<Locator> {
  await loadWorkflow(page, ROOTS_WORKFLOW);
  const dialog = page.getByRole("dialog", {
    name: /external file root/,
  });
  await dialog.waitFor();
  await dialog.getByRole("checkbox", { name: /design-assets/ }).uncheck();
  await waitForStableBox(dialog);
  return dialog;
}

/** Opens the Create Workflow from Template dialog on a template by name. */
async function templateDialog(page: Page, template: string): Promise<Locator> {
  await waitForDashboard(page);
  await page.getByRole("button", { name: "Open workflow menu" }).click();
  await page.getByRole("option", { name: "New From Template..." }).click();
  const dialog = page.getByRole("dialog", {
    name: "Create Workflow from Template",
  });
  await dialog.waitFor();
  await dialog.locator("#template-select").click();
  await page.getByRole("button", { name: template, exact: true }).click();
  await dialog
    .getByRole("heading", { name: "Variables" })
    .waitFor({ timeout: 10_000 });
  return dialog;
}

/** Waits for the harness picker to show its choice (and its quota). */
async function settleDialog(dialog: Locator): Promise<void> {
  await dialog.page().waitForTimeout(500);
  await waitForStableBox(dialog);
}

async function fullFeatureTemplate(page: Page): Promise<Locator> {
  const dialog = await templateDialog(page, "Full Feature Pipeline");
  await dialog
    .getByRole("textbox", { name: "featureDescription" })
    .fill("Let users tag notes and search them by tag and full text.");
  await dialog
    .getByRole("textbox", { name: "Workflow Name" })
    .fill("notes-tags");
  // Last, so it keeps the focus ring and its Save as default link shows.
  await dialog
    .getByRole("textbox", { name: "testCommand" })
    .fill("npm run test:unit");
  await settleDialog(dialog);
  return dialog;
}

async function bugFixTemplate(page: Page): Promise<Locator> {
  const dialog = await templateDialog(page, "Bug Fix");
  await dialog.getByRole("button", { name: "severity" }).click();
  await page.getByRole("button", { name: "medium", exact: true }).click();
  await dialog.getByRole("textbox", { name: "area" }).fill("src/routes");
  await dialog
    .getByRole("textbox", { name: "bugReport" })
    .fill(
      "GET /notes?tag=Work returns nothing because tags are stored lowercase."
    );
  await dialog.getByRole("button", { name: /reviewModel/ }).click();
  await page.getByRole("button", { name: /Luna/ }).first().click();
  await dialog
    .getByRole("textbox", { name: "Workflow Name" })
    .fill("fix-tag-case");
  await settleDialog(dialog);
  return dialog;
}

/** Tall enough that the dialog fits without scrolling inside. */
const TEMPLATE_VIEWPORT = { width: 1280, height: 1400 };
const DRY_RUN_VIEWPORT = { width: 1280, height: 800 };

/** The hero workflow's Dry Run, from its name's context menu. */
async function openDryRun(page: Page): Promise<Locator> {
  // The finished run: the plan file its later steps reference exists only
  // once step 2 has written it, and without it the Dry Run lists diagnostics.
  await openHeroRun(page);
  await page
    .getByRole("button", { name: "Edit workflow name" })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Dry Run" }).click();
  const dialog = page.getByRole("dialog", { name: /^Dry Run/ });
  await dialog.getByText("Workflow summary").waitFor();
  await dialog.getByText("Workflow timeline").waitFor();
  await waitForStableBox(dialog);
  await maskHomeFolder(page);
  return dialog;
}

/**
 * Shows the home folder's name as "demo" in the dialog's text: the Claude
 * executable resolves to the real `C:\Users\<name>\.local\bin`, and the
 * capture home only covers where ctrlyoke keeps its own files.
 */
async function maskHomeFolder(page: Page): Promise<void> {
  await page.evaluate((name) => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.includes(name)) {
        node.textContent = node.textContent.replaceAll(
          new RegExp(`Users([\\\\/])${name}`, "gi"),
          "Users$1demo"
        );
      }
    }
  }, os.userInfo().username);
}

async function dryRunOverview(page: Page): Promise<void> {
  await openDryRun(page);
}

async function dryRunCommand(page: Page): Promise<Clip> {
  const dialog = await openDryRun(page);
  await dialog.getByRole("button", { name: /plan$/ }).first().click();
  await dialog.getByRole("tab", { name: "Command" }).click();
  await dialog.getByText("Arguments", { exact: true }).waitFor();
  // The tab renders after openDryRun's mask ran.
  await maskHomeFolder(page);
  const modal = await boxOf(dialog);
  // The last row, so the crop ends below it.
  const last = await boxOf(
    dialog.getByText("Native permission arguments", { exact: true })
  );
  return {
    x: modal.x,
    y: modal.y,
    width: modal.width,
    height: Math.round(last.y + last.height + 24 - modal.y),
  };
}

export const workflowDocs: Shot = {
  id: "workflow-docs",
  description:
    "Workflow docs: script step editor, end condition retry, appended step, external roots approval, template dialogs, Dry Run",
  stages: [
    {
      // history with every lineage excluded only writes project.json: usage alone leaves
      // a project folder with no metadata, which fails activation.
      host: { history: { exclude: /./ }, usage: true },
      stills: [
        still(
          "template-modal-full-feature-1344x1904.png",
          TEMPLATE_VIEWPORT,
          fullFeatureTemplate
        ),
        still(
          "template-modal-variable-types-1344x1528.png",
          TEMPLATE_VIEWPORT,
          bugFixTemplate
        ),
      ],
    },
    {
      startTag: hero.startTag,
      host: { replay: { bundleDir: hero.bundleDir, speed: 0 } },
      stills: [
        still(
          "dry-run-overview-2560x1600.png",
          DRY_RUN_VIEWPORT,
          dryRunOverview
        ),
        still("dry-run-command-2560x1008.png", DRY_RUN_VIEWPORT, dryRunCommand),
      ],
    },
    {
      stills: [
        still("script-step-editor-1596x1448.png", WIDE, scriptStepEditor),
        still("end-condition-retry-1594x724.png", WIDE, endConditionRetry),
      ],
    },
    {
      workflows: ["docs-dynamic.ctrlyoke.yaml"],
      stills: [
        still("dynamic-workflow-append-2560x1600.png", WIDE, dynamicAppend),
      ],
    },
    {
      stills: [
        still(
          "external-roots-approval-896x592.png",
          WIDE,
          externalRootsApproval
        ),
      ],
    },
  ],
};
