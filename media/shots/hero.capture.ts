import path from "node:path";
import type { Page } from "playwright";
import {
  type DashboardPage,
  editorLine,
  expandAllDiffs,
  openWorkspaceFile,
  pasteRenderedImage,
  resetPageScroll,
  scrollEditorToLine,
  waitForDashboard,
  WORKFLOWS_DIR,
} from "../lib/dashboard.ts";
import { edgeToEdge } from "../compositions/edit.ts";
import { FIXTURES_DIR } from "../lib/paths.ts";
import type { Timeline } from "../lib/timeline.ts";
import { complete, typeProse } from "../lib/typing.ts";
import type { VideoShot } from "../lib/video.ts";
import {
  CONVERSATION_BEATS as TALK,
  CONVERSATION_TAKE,
  HERO_BEATS,
  HERO_JUMPS,
  HERO_STEP_COUNT,
  HERO_TAKE,
} from "./hero.beats.ts";

/** Written by replay from the bundle's workflow name (RunReplaySession). */
export const HERO_WORKFLOW = `${WORKFLOWS_DIR}/notes-tagging-and-search-api.ctrlyoke.json`;
export const HERO_WORKFLOW_NAME = "Notes Tagging and Search API";
/** Startup can stall for a while once a workflow is loaded (see lib/dashboard.ts). */
const STARTUP_TIMEOUT_MS = 120_000;
/** The replayed run takes about three minutes at a 1.2 s idle-gap cap. */
const RUN_TIMEOUT_MS = 10 * 60_000;
const VIEWPORT = { width: 1350, height: 900 } as const;

/**
 * The conversation recorded in fixtures/runs/conversation: the lines of the
 * GET /notes handler that build its response, as the selection chip.
 */
const SELECTED_FILE = "src/routes/notes.ts";
const SELECTION = { from: 88, to: 90 } as const;
/** The terminal screenshot the prompt pastes. */
const PASTED_IMAGE = path.join(
  FIXTURES_DIR,
  "paste",
  "notes-sort-ignored.html"
);
const FOLLOW_UP = "Looks good, commit it.";

export async function loadHeroWorkflow(page: DashboardPage): Promise<void> {
  const menu = page.getByRole("button", { name: "Open workflow menu" });
  await menu.waitFor();
  await page
    .getByLabel("Loading ctrlyoke…")
    .waitFor({ state: "hidden", timeout: STARTUP_TIMEOUT_MS });
  await menu.click();
  await page.getByRole("option", { name: "Load from File..." }).click();
  await page
    .getByPlaceholder("path/to/workflow.ctrlyoke.yaml")
    .fill(HERO_WORKFLOW);
  await page.getByRole("button", { name: "Load File" }).click();
  await page.getByText("Load Workflow File").waitFor({ state: "hidden" });
  await stepCount(page)
    .getByText(`${HERO_STEP_COUNT} steps`, { exact: true })
    .waitFor();
  // Replay writes the recorded workflow's name into the file's root `name`.
  await page
    .getByRole("button", { name: "Edit workflow name" })
    .getByText(HERO_WORKFLOW_NAME, { exact: true })
    .waitFor();
  await resetPageScroll(page);
}

/**
 * The steps panel's status row: "6 steps" when idle or finished, "2/6 done"
 * while running. The workflows menu repeats "6 steps", so scope to it.
 */
export function stepCount(page: DashboardPage) {
  return page.getByLabel("Step status", { exact: true });
}

/** The status row's text while a run of `total` steps has finished `done`. */
export function stepsDone(done: number, total: number): string {
  return `${done}/${total} done`;
}

/** Picks `option` in one of the Workflow Properties panel's dropdowns. */
async function pickProperty(
  page: Page,
  property: RegExp,
  option: string
): Promise<void> {
  await page
    .getByTestId("settings-panel")
    .getByRole("button", { name: property })
    .click();
  await page.getByRole("button", { name: option }).click();
}

/**
 * The conversation's opening frame: a new workflow set to Claude Code with
 * Sonnet, as the recording was (headless, so the output streams into the
 * Output pane), the properties panel left open (it balances the wide frame,
 * as in the workflow take), and notes.ts open in the workspace viewer with
 * the selection in view.
 */
async function prepareConversation(page: Page): Promise<void> {
  await waitForDashboard(page);
  await pickProperty(
    page,
    /^Harness, harness:/,
    "Claude Code, harness: claude-cli"
  );
  await pickProperty(page, /^Model, property model/, "Sonnet, model: sonnet");
  await pickProperty(
    page,
    /^Execution Mode, property executionMode/,
    "Headless, executionMode: headless"
  );
  await resetPageScroll(page);
  const editor = await openWorkspaceFile(page, SELECTED_FILE);
  // The whole GET /notes handler above the selection, the response below it.
  await scrollEditorToLine(editor, SELECTION.from, 14);
  await resetPageScroll(page);
}

/**
 * Waits for the turn just sent, the `count`th step, to run and finish. The
 * status row reads "<count> steps" before it starts, too.
 */
async function waitForTurn(page: Page, count: number): Promise<void> {
  await stepCount(page)
    .getByText(stepsDone(count - 1, count), { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  await stepCount(page)
    .getByText(count === 1 ? "1 step" : `${count} steps`, { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
}

/**
 * Lines of code become a selection chip, a screenshot is pasted, a file is
 * referenced, and the prompt goes to Claude Code. Its answer streams in, with
 * every edit as a diff; then the follow-up asks it to commit.
 */
async function recordConversation(
  page: Page,
  timeline: Timeline
): Promise<void> {
  const editor = page.getByRole("textbox", { name: "File editor" });
  await timeline.hold(1);

  const first = await editorLine(editor, SELECTION.from);
  const last = await editorLine(editor, SELECTION.to);
  timeline.focusArea(
    {
      x: first.start.x - 48,
      y: first.start.y - 120,
      w: 720,
      h: last.end.y - first.start.y + 200,
    },
    TALK.CODE
  );
  await timeline.clickAt(first.start, TALK.SELECT_START);
  await timeline.hold(0.4);
  await timeline.clickAt(last.end, TALK.SELECT_END, { shift: true });
  await timeline.hold(0.6);
  // Right-click in the middle line's indentation: over a word, the editor's
  // hover tooltip can open before the menu does, and at the line's right end
  // the menu opens past the edge of the zoom.
  await timeline.clickAt(
    { x: first.start.x + 8, y: (first.start.y + last.end.y) / 2 },
    TALK.MENU,
    { button: "right" }
  );
  const addSelection = page.getByRole("menuitem", {
    name: "Add Selection to ctrlyoke",
  });
  await addSelection.waitFor();
  await timeline.hold(0.5);
  await timeline.click(addSelection, TALK.ADD_SELECTION);
  await timeline.hold(0.4);
  await timeline.click(
    page.getByRole("button", { name: "Close workspace viewer" }),
    TALK.CLOSE_VIEWER
  );

  const prompt = page.getByRole("textbox", { name: "Prompt editor" });
  await prompt
    .getByTitle(`#selection:${SELECTED_FILE}:${SELECTION.from}-${SELECTION.to}`)
    .waitFor();
  const header = await page
    .getByRole("button", { name: "Collapse editor" })
    .boundingBox();
  const box = await prompt.boundingBox();
  if (!header || !box) throw new Error("the prompt editor is not visible");
  // The middle column edge to edge, so the zoom's frame ends on the borders
  // of the steps and Workflow Properties panels instead of cutting through.
  const column = await page
    .getByRole("region", { name: "Output", exact: true })
    .boundingBox();
  if (!column) throw new Error("the output pane is not visible");
  timeline.focusArea(
    edgeToEdge({ x: column.x, y: header.y - 4, w: column.width, h: 150 }),
    TALK.EDITOR
  );
  await page.mouse.move(0, 0);
  await prompt.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await timeline.hold(0.5);
  await typeProse(page, "ignores sort and order: ");
  timeline.mark(TALK.PASTE);
  await pasteRenderedImage(page, prompt, PASTED_IMAGE);
  await timeline.hold(0.8);
  await page.keyboard.press("Enter");
  await typeProse(
    page,
    "Support sort=createdAt|title and order=asc|desc, validated like page, with tests in "
  );
  await complete(page, timeline, {
    typed: "@notes.te",
    option: "notes.test.ts",
    labels: { open: TALK.open("tests"), pick: TALK.pick("tests") },
  });
  // The completion leaves a space after the chip; the sentence ends on it.
  await page.keyboard.press("Backspace");
  await typeProse(page, ".");
  await timeline.hold(1.2);
  timeline.mark(TALK.WRITTEN);

  const run = page.getByRole("button", { name: "Run", exact: true }).last();
  await timeline.click(run, TALK.SEND);
  await page.mouse.move(0, 0);
  await expandAllDiffs(page);
  const output = page.getByRole("region", { name: "Output", exact: true });
  await timeline.focus(output, TALK.OUTPUT);
  await waitForTurn(page, 1);
  timeline.mark(TALK.ANSWERED);
  await timeline.hold(1.5);

  await prompt.focus();
  timeline.mark(TALK.FOLLOW_UP);
  await typeProse(page, FOLLOW_UP);
  await timeline.hold(0.6);
  await timeline.click(run, TALK.SEND_FOLLOW_UP);
  await page.mouse.move(0, 0);
  await waitForTurn(page, 2);
  timeline.mark(TALK.DONE);
  await timeline.hold(2.5);
}

/** The workflow take: run the workflow, then jump back through the minimap. */
async function recordWorkflow(page: Page, timeline: Timeline): Promise<void> {
  const output = page.getByRole("region", { name: "Output", exact: true });
  await timeline.hold(1.5);
  await timeline.click(
    // The heading row's Run, not the editor footer's (which queues a prompt).
    page.getByRole("button", { name: "Run", description: "Run draft" }),
    HERO_BEATS.RUN
  );
  // Not a beat, so the edit draws no pointer for it.
  await expandAllDiffs(page);
  await page.mouse.move(0, 0);
  await timeline.focus(output, HERO_BEATS.OUTPUT);
  for (let step = 2; step <= HERO_STEP_COUNT; step++) {
    await stepCount(page)
      .getByText(stepsDone(step - 1, HERO_STEP_COUNT), { exact: true })
      .waitFor({ timeout: RUN_TIMEOUT_MS });
    timeline.mark(HERO_BEATS.step(step));
  }
  await stepCount(page)
    .getByText(`${HERO_STEP_COUNT} steps`, { exact: true })
    .waitFor({ timeout: RUN_TIMEOUT_MS });
  timeline.mark(HERO_BEATS.DONE);
  await timeline.hold(2);

  // The output's right side, minimap included: where the jumps happen.
  const area = await output.boundingBox();
  if (!area) throw new Error("the output pane is not visible");
  const width = area.width * 0.55;
  timeline.focusArea(
    { x: area.x + area.width - width, y: area.y, w: width, h: area.height },
    HERO_BEATS.MINIMAP
  );
  for (const step of HERO_JUMPS) {
    const marker = page.getByRole("group", {
      name: `Step ${step}`,
      exact: true,
    });
    await timeline.hover(marker, HERO_BEATS.peek(step));
    await timeline.hold(1.2);
    await timeline.click(
      marker.getByRole("button", { name: step, exact: true }),
      HERO_BEATS.jump(step)
    );
    await timeline.hold(2.5);
  }
  await timeline.hold(1);
}

/**
 * The landing hero (SCREENSHOTS_AND_MEDIA_PLAN.md #6), two replayed runs in
 * one clip: a conversation with Claude Code (a selection, a pasted
 * screenshot and a file reference, the answer streaming in, then "commit
 * it"), then the six-harness workflow running start to finish with one
 * minimap jump back. The edit is `compositions/Hero.tsx`.
 */
export const hero: VideoShot = {
  id: "hero",
  description:
    "Landing hero: a conversation with Claude Code, then a six-harness workflow",
  composition: "Hero",
  outputs: {
    av1: "hero-av1-2700x1800.mp4",
    h264: { file: "hero-h264-1350x900.mp4", width: 1350 },
    // The conversation's answer streaming, so the poster alone says what it is.
    poster: { file: "hero-poster-2700x1800.webp", atSeconds: 14 },
    // The Marketplace README can't play video: the opening as a GIF, long
    // enough to show the prompt sent and the answer starting to stream.
    gif: { file: "readme-demo-900x600.gif", width: 900, seconds: 16, fps: 6 },
  },
  takes: [
    {
      id: CONVERSATION_TAKE,
      viewport: VIEWPORT,
      run: "conversation",
      // The answer's own rhythm, with thinking pauses kept short.
      replay: { maxGapMs: 1500 },
      prepare: prepareConversation,
      record: recordConversation,
    },
    {
      id: HERO_TAKE,
      viewport: VIEWPORT,
      run: "hero",
      // Long thinking pauses play as 1.2 s, so the 18-minute run records in
      // about three; the edit speeds the stretches up further.
      replay: { maxGapMs: 1200 },
      prepare: loadHeroWorkflow,
      record: recordWorkflow,
    },
  ],
};
