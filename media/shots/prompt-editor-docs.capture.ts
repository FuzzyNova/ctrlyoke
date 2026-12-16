/**
 * Prompt editor completions in the docs: the `@` list over a prompt with
 * file, symbol and `$previous` chips (guide/prompt-editor.md), and `!` listing
 * secret names (workflows/secrets.md). Both are typed into a new prompt in
 * demo-app's own workflows.
 */
import type { Locator, Page } from "playwright";
import {
  loadWorkflow,
  resetPageScroll,
  waitForStableBox,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import type { Clip, Shot } from "../lib/shot.ts";
import { pickCompletion, selectCompletion } from "../lib/typing.ts";

/** One step, so `$previous` has something to point at. */
const DEMO_WORKFLOW = `${WORKFLOWS_DIR}/prompt-editor-demo.ctrlyoke.yaml`;
/** Declares or references DEMO_API_KEY, DEMO_DB_PASSWORD and DEMO_WEBHOOK_TOKEN. */
const SECRETS_WORKFLOW = `${WORKFLOWS_DIR}/docs-secrets.ctrlyoke.yaml`;
/**
 * The editor alone fills the panel once the output pane is collapsed. Any
 * shorter and the dashboard overflows, sliding the editor's header under the
 * app header.
 */
const VIEWPORT = { width: 1280, height: 560 };

async function newPrompt(page: Page, workflow: string): Promise<Locator> {
  await loadWorkflow(page, workflow);
  await page.getByRole("button", { name: "Collapse output" }).click();
  await resetPageScroll(page);
  const prompt = page.getByRole("textbox", { name: "Prompt editor" });
  await prompt.click();
  return prompt;
}

/**
 * Picks a completion and goes on typing. A pick ends with a space; `rest`
 * brings its own, so punctuation sits against the chip.
 */
async function pickThen(
  page: Page,
  typed: string,
  option: string,
  rest: string
): Promise<void> {
  await pickCompletion(page, typed, option);
  await page.keyboard.press("Backspace");
  await page.keyboard.type(rest);
}

/** Leaves the list open, its option chosen, with the pointer out of the way. */
async function showList(
  page: Page,
  typed: string,
  option: string
): Promise<void> {
  await selectCompletion(page, typed, option);
  await page.mouse.move(0, 0);
  // The editor scrolls the body to keep the caret and its list in view.
  await resetPageScroll(page);
}

async function promptEditorCompletions(page: Page): Promise<Locator> {
  await newPrompt(page, DEMO_WORKFLOW);
  await page.keyboard.type("Add tag filtering to ");
  await pickThen(page, "@notes.t", "notes.ts", " using the helpers in ");
  await pickThen(
    page,
    "@notesSt",
    "notesStore.ts",
    ", and follow the plan in "
  );
  await pickThen(page, "$prev", "previous", ". Add cases to ");
  await showList(page, "@tes", "tests/");
  return page.getByTestId("editor-panel");
}

async function secretNameCompletion(page: Page): Promise<Clip> {
  await newPrompt(page, SECRETS_WORKFLOW);
  await page.keyboard.type("Deploy the preview build using ");
  await showList(page, "!DE", "DEMO_API_KEY");
  // The header, the prompt and the list: nothing below it but empty editor.
  const editorPanel = page.getByTestId("editor-panel");
  await waitForStableBox(editorPanel);
  await resetPageScroll(page);
  const panel = await editorPanel.boundingBox();
  const list = await page
    .getByRole("listbox", { name: "Completions" })
    .boundingBox();
  if (!panel || !list) throw new Error("the editor or its list is not visible");
  return {
    x: panel.x,
    y: panel.y,
    width: panel.width,
    height: Math.round(list.y + list.height + 12 - panel.y),
  };
}

export const promptEditorDocs: Shot = {
  id: "prompt-editor-docs",
  description:
    "Prompt editor completions in the docs: @ references and ! secret names",
  stages: [
    {
      workspaceSettings: {
        defaults: { harness: "claude-cli", models: { "claude-cli": "haiku" } },
      },
      stills: [
        {
          file: "prompt-editor-completions-1596x968.png",
          viewport: VIEWPORT,
          setup: promptEditorCompletions,
        },
        {
          file: "secret-name-completion-1594x268.png",
          viewport: VIEWPORT,
          setup: secretNameCompletion,
        },
      ],
    },
  ],
};
