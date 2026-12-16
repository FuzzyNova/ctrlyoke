/**
 * docs/guide/terminal.md: the Terminal tab after an interactive step's harness
 * answered a question about the project, with a shell open beside it. Replay
 * has no PTY, so the step runs live on OpenCode's free model (no sign-in).
 */
import type { Locator, Page } from "playwright";
import { loadWorkflow, WORKFLOWS_DIR } from "../lib/dashboard.ts";
import type { Shot } from "../lib/shot.ts";
import { stepCount, stepsDone } from "./hero.capture.ts";

const WORKFLOW = "docs-terminal.ctrlyoke.yaml";
/** The step's name in the workflow fixture. */
const STEP_NAME = "Describe the project";
/** The harness's startup and its answer. */
const STEP_TIMEOUT_MS = 180_000;

function terminalTab(page: Page): Locator {
  return page.getByRole("tab", { name: "Terminal", exact: true });
}

/** Runs the step, opens a shell beside it, and shows the step's terminal again. */
async function aiAndShellTabs(page: Page): Promise<Locator> {
  await loadWorkflow(page, `${WORKFLOWS_DIR}/${WORKFLOW}`);
  await page
    .getByRole("button", { name: "Run", description: "Run draft" })
    .click();
  const status = stepCount(page);
  await status
    .getByText(stepsDone(0, 1), { exact: true })
    .waitFor({ timeout: STEP_TIMEOUT_MS });
  await status.getByText(/^1 step/).waitFor({ timeout: STEP_TIMEOUT_MS });
  await page.getByRole("button", { name: "Collapse steps" }).click();
  await page
    .getByRole("button", { name: "Collapse workflow properties" })
    .click();
  await terminalTab(page).click();
  await page.getByRole("button", { name: "New terminal" }).click();
  // A rail entry's title is its full label, whether the rail is wide or narrow.
  await page.getByTitle(`1. ${STEP_NAME}`, { exact: true }).click();
  // The TUI redraws at the narrower width the collapsed panels and the rail leave it.
  await page.waitForTimeout(2000);
  return page.getByTestId("output-panel");
}

export const terminal: Shot = {
  id: "terminal",
  description:
    "docs/guide/terminal.md: an AI terminal and a shell in the Terminal tab",
  stages: [
    {
      workflows: [WORKFLOW],
      // Larger than the default, so the 1× still stays legible in the docs column.
      workspaceSettings: { terminal: { fontSize: 16 } },
      stills: [
        {
          file: "terminal-ai-and-shell-tabs-1112x614.png",
          viewport: { width: 1180, height: 840 },
          // The WebGL terminal only renders right at 1×.
          scale: 1,
          setup: aiAndShellTabs,
        },
      ],
    },
  ],
};
