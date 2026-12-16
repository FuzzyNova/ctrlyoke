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
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import type { Clip, Shot, Still } from "../lib/shot.ts";
import { blur } from "./history.capture.ts";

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

export const workflowDocs: Shot = {
  id: "workflow-docs",
  description:
    "Workflow docs: script step editor, end condition retry, appended step, external roots approval",
  stages: [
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
