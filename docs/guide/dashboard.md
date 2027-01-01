# The dashboard

The ctrlyoke dashboard is where you build, run and review workflows. In VS Code
it opens in the secondary side bar; you can drag its tab to the bottom panel for
a wider layout. In [Grok Build](/guide/installation#other-editors) it opens in the
left side bar. The same dashboard also runs in a browser (see
[Browser dashboard](/guide/remote-dashboard)).

![The dashboard mid-run in a wide browser window, with numbered callouts on the header, the steps panel with step 4 of six running on Copilot CLI, the output, the prompt editor with a drafted prompt, and Workflow Properties](/screenshots/dashboard-tour-annotated-2560x1600.png)

## Layout

| #   | Area                    | What it holds                                                                                                                                  |
| --- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Header**              | Workflow actions, the workflow name and state, the run controls, and buttons for history search and settings.                                  |
| 2   | **Steps panel**         | Every step in the workflow, its status, and the final step at the bottom.                                                                      |
| 3   | **Output**              | The output of each step as it runs, with a **Terminal** tab beside it for interactive sessions. See [The output pane](/guide/output).          |
| 4   | **Prompt editor**       | Write a new step, or select a step to edit it. Its footer holds the per-step quick pickers and the **Append** and **Run** buttons.             |
| 5   | **Workflow Properties** | The workflow-level harness, definitions, validation, MCP, hooks and permissions. See [Workflow properties panel](/workflows/properties-panel). |

On a wide window these sit side by side: steps on the left, output above the
prompt editor in the centre, and Workflow Properties on the right. Drag the
dividers to resize them, or collapse the steps panel to a narrow rail of step
chips with **Collapse to sidebar**.

The button that opens the steps drawer on a narrow screen, and the top of the
collapsed rail, both show the step count: how many steps the workflow has, or,
while a run is in progress, how many are done out of how many there are (`3/5`
on the button, the two numbers stacked on the rail). The button widens to fit a
longer count, and the Workflow Properties button widens with it. From 1,000 the
numbers are shortened and rounded down, so `1.5K` means at least 1,500; the
tooltip gives the exact numbers. The count turns red once a step fails, and it briefly grows and
flashes each time a step is added, so a prompt you queue during a run visibly
lands even when the step list is out of sight.

When the dashboard is narrower than 640 px (a typical side bar, or a phone), the
steps panel and Workflow Properties become drawers, and the header becomes one
row: **New**, the workflow name and state badge, and **… More actions**. A bar
at the bottom of the screen holds the button that opens the steps drawer on the
left, the [run controls](#run-controls) in the middle, and the button that opens
Workflow Properties on the right. On a touchscreen that bar hides while the
keyboard is open.

**More actions** holds the rest of the header, in the same order as on a wide
window: **Save workflow**, **Undo**, **Redo**, **Back** and **Forward** in a row
at the top (the menu stays open while you tap them), then **Search history**,
**Files and changes** (browser dashboard only) and **Settings**.

### The header

From left to right:

- **New**: start a blank workflow. Its menu also has **New From Template...**,
  **Load from File...**, **Append Steps from File...**, **Append as
  Sub-workflow…** (adds one step that runs a file as a child run; see
  [Appending a workflow file as a sub-workflow](/workflows/sub-workflow-steps#queuing-a-workflow-file-as-a-sub-workflow))
  and **Duplicate Workflow…**. **Append Steps from File...** copies only the
  file's steps onto the end of this workflow; its workflow-level settings,
  such as its final step, are not copied. Neither append starts or stops
  anything: a running workflow picks the new steps up when it reaches them,
  and on a finished run you press **Continue** to run them. While you view a
  run, **Duplicate Workflow…** reads **Duplicate This Run as New Workflow…**.
- **Save workflow**: save the workflow as a `.ctrlyoke.yaml` or `.ctrlyoke.json`
  file, or as a template.
- **Undo** and **Redo**: undo edits to the workflow definition. The chevron shows
  the undo history. To undo the files a step changed, see
  [File changes and undo](/guide/file-changes).
- **Back** and **Forward** (on layouts at least 768 px wide): move between the
  workflows and runs you viewed.
- The **workflow name and state** badge, which opens the
  [workflow menu](#the-workflow-menu). Click the name to rename the workflow.
  A workflow loaded from a file starts with the file's
  [`name`](/reference/workflow-schema#workflow-file-name), or its file name
  when it has none. Renaming doesn't edit the file; the next Save writes the
  new name into it.
- The [run controls](#run-controls).
- **Search History** (`Alt+K`), **Files and changes** (`Alt+X`,
  browser dashboard only; see [Workspace viewer](/guide/workspace-viewer)) and
  **Settings** (`Alt+G`). See [Settings](/guide/settings).

The state badge reads **Ready**, **Running**, **Pausing...**, **Paused**,
**Stopped**, **Cancelling...**, **Completed** or **Error**.

## Run controls

The header has three run buttons. Their meaning follows the state of the
workflow you're viewing.

| Viewing                           | First button | Second button    | Third button    |
| --------------------------------- | ------------ | ---------------- | --------------- |
| A new workflow that has never run | **Run**      | Pause (disabled) | Stop (disabled) |
| A running workflow                | disabled     | **Pause**        | **Stop**        |
| A workflow that is pausing        | disabled     | **Cancel pause** | **Stop**        |
| A paused workflow                 | disabled     | **Resume**       | **Stop**        |
| A stopped or failed run           | **Re-run**   | **Resume**       | disabled        |
| A completed run                   | **Re-run**   | disabled         | disabled        |
| A run you rewound (see below)     | **Restart**  | **Continue**     | disabled        |

- **Run** starts the workflow from its first step.
- **Re-run** creates a new run from the same steps and settings and starts it.
  The earlier run stays in history unchanged. By default it asks first unless
  the workflow is a favorite, so the workflows you re-run often start straight
  away. Change this with
  [`ui.confirmRerunOperations`](/reference/settings#ui-confirmrerunoperations)
  (**Always**, **Except favorites** or **Never**). The dialog lists the same
  three choices with your current one selected, so you can change it there.
- **Pause** lets the current step finish, then stops before the next one. A
  banner reads "Workflow will pause after the current step completes", with a
  **Cancel** button. The button changes to **Cancel pause** as soon as you
  click it, even if the dashboard is still catching up. While paused you can
  edit, add, reorder or delete the remaining steps.
- **Resume** continues a paused, stopped or failed run from where it left off.
- **Stop** ends the current step immediately and stops the workflow.

Right-click (or long-press) the workflow name for a [Dry Run](/guide/dry-run) of
the whole workflow. The execution buttons have no context menu. To end one
running step without stopping the workflow, use **End Step Early** on that
step's [menu](#step-menu).

If a run belongs to the CLI, `ctrlyoke server`, or another VS Code window, the
dashboard shows it read-only with a lock banner. Its Stop button still works: it
stops the run in the process that owns it.

### Continuing from an earlier step {#continuing}

You can take a finished, stopped or paused run back to an earlier step:

- Choose **Set Start Position** on a completed step, or click the arrow under
  its status icon. The arrow shows while the step is selected or you point at it.
- Edit a completed step and click **Update** ("Update prompt and reset execution
  to this step").

The steps from that point on reset to pending, and a banner reads **Continuing
run from step N**. Edit the remaining steps if you need to, then:

![The header of a completed run rewound to step 5: Restart and Continue are enabled, and a banner reads "Continuing run from step 5" with "Can't be undone after continuing" and Discard Continuation](/screenshots/dashboard-continuing-banner-2560x200.png)

- **Continue** runs the edited steps in the same run.
- **Restart** discards the continuation and starts a new run from the beginning.
- **Discard Continuation** (in the banner) puts the run back the way it was.

::: warning
Continuing can't be undone. Once you continue, the output history is kept, but
the run's captured file state for the re-run steps is overwritten. Use
**Restart** if you want to keep the earlier run intact.
:::

Doing either on the _first_ step creates a new run instead, because there are no
earlier steps to keep. The new run includes your edit and doesn't start until
you click its run button. The finished run stays in history unchanged.

Setting the start position to a _later_ pending step skips the steps before it
instead.

## Adding steps: Append and Run {#adding-steps-queue-and-run}

When the prompt editor holds a new step, its footer has two buttons. Both
append the step to the workflow's queue of pending steps:

- **Append** (`Ctrl+Shift+Enter`) appends the step to the end of the queue
  without starting anything.
- **Run** (`Ctrl+Enter`) appends the step and makes sure the workflow runs. If
  the workflow still has pending steps, the new step goes to the front of the
  queue, ahead of them. The button reads **Run Next** whenever the step won't
  start at once: while a step is running, the new one runs as soon as that step
  finishes. On a completed run it resumes that run with the new step.

With no workflow loaded, both buttons create a new workflow.

To reach a running step now instead of after it finishes, send the prompt as a
[steer message](#the-run-menu) with `Alt+Enter`.

The row below the steps header shows progress and running, failed, or skipped counts when present. Selecting multiple steps replaces the counts with the selection count and **Clear**.

When the list is empty, **Add a step** opens the same menu, while **Create from Template** starts from a template. You can also write a prompt in the editor and use **Append (+)** or **Run**.

### The Add step menu {#add-step-menu}

**Add** in the steps panel header adds a step without writing it in the editor
first, and without running anything. Its menu has three rows:

- **New prompt step**
- **New script step**
- **New sub-workflow step**, which holds an inline workflow with no steps yet

Each row inserts an empty step at the end of the queue and opens it in the
editor, ready to write, with **Save** as its action. On a phone the steps panel
closes so the editor is in view. The same rows are in the context menus:
right-click (or long-press) blank space in the steps panel for **Add step**, or
a step for **Insert step after**, which adds the new step after it. Inside an
[inline workflow](/workflows/sub-workflow-steps#editing-an-inline-workflow) the
step goes into the inline workflow. The menu is disabled for the same reasons
as **Paste Step**: an externally managed workflow, a read-only workflow or one
that is cancelling.

Below the three rows, after a divider, the menu lists **step presets**: saved
steps you can add in two taps. **Prompt presets**, **Script presets** and
**Workflow presets** each open a list and appear only when they have something
to offer. A row shows the preset's name and description, and a prompt preset
also shows its harness and model when it sets them. Five presets are built in
(`fix-tests`, `fix-lint`, `fix-build`, `review-changes`, and `merge-branch`);
others come from the `stepPresets` map in your user or workspace settings, or
in the workflow itself. **Script presets** also lists, under **Condition
presets**, every condition preset with `usedAs: any`: the workflow's own first,
then those in your settings library that the workflow doesn't define. Choosing
one adds a script step that refers to it, and a library preset is copied into the
workflow's `conditions` at the same time (one undo removes both). **Workflow
presets** also lists your **Favorite workflows** (every favorite except the
workflow you are editing). A favorite that was started from a file adds a
sub-workflow step that points at that file, written the same way the step editor's file chooser writes
it. A favorite with no file, or whose file no longer exists, is copied in as an
inline workflow instead, after the same confirmation as **Copy from existing…**.

**Manage presets…**, at the bottom of the menu, opens
[Settings → Workflow → Definitions](/guide/settings), where you add, rename, delete and
describe presets in your library, and **Edit step** opens a preset's step in the
editor (**Save** writes it back to the preset, **Cancel** discards the edit).
See [Step presets](/workflows/end-conditions#step-presets) for the preset
format, lookup rules and MCP behavior.

Choosing a preset adds a **linked step**: it stays linked to the preset in the
workflow's `stepPresets` map, so editing the preset changes every linked step
that hasn't started yet (a step that has started keeps what it ran). If the
workflow doesn't define the preset yet (a library or built-in one), it is
copied into the workflow's `stepPresets` in the same change, so one undo removes
both; inside an inline workflow it goes into that definition's own map. A script
preset whose params become environment values is added as an ordinary copy,
since a link can't carry those values. A linked step shows a chip with the
preset's name on its row, and **Edit Preset…** in its menu (or clicking the
chip) opens the preset in the editor. A preset that declares params
(such as `branch` in `merge-branch`) first opens an **Add "name"** form; a
param with no default must be filled in before **Add step** is enabled. The new
step is selected but not focused, and nothing runs, even while the workflow is
running.

To save a step as a preset, choose **Save as Preset…** in a step's menu (or the
final step's menu), or press the **Save as preset** button in the editor header.
The button saves what the editor shows now, including edits you haven't saved
yet, and is disabled while the editor is empty. **Save as Preset…** isn't offered
for a multi-selection. The dialog asks for:

- **Name**: a letter first, then letters, digits, `_` or `-`. You get a warning,
  not an error, when another source already has a preset of that name (the
  lookup order is the workflow, the workspace library, the user library, then
  the built-ins; the first match wins). The dialog won't save a library preset
  under a built-in's name, but a workflow's own presets can reuse one.
- **Description**, shown beside the preset in the menu.
- **Save to**: **This workflow**, **User library** or **Workspace library**.
  Saving over an existing name in the same place asks you to confirm first.
- **Params**: every `{word}` in the step's text is listed. Check one to ask for
  its value each time the preset is added, with an optional description and a
  default (a param with no default is required). Unchecked ones stay as written.
- **Available to agents (MCP)**, on by default. Turn it off to keep the preset
  out of the agent-facing list.
- **Link this step to the new preset**, on by default when you save a queue
  step from its menu to **This workflow** with no params and no existing preset
  of that name. The step becomes a linked step to the new preset, in the same
  undoable change.

On Settings → Workflow → Definitions, check **Add to new workflows** on a step preset to copy it into new workflows.

The preset keeps the step as written, minus its run state. Condition presets the
step refers to are saved with it and added to the target workflow when the preset
is used. A sub-workflow step that names its workflow by a relative path keeps the
path, so a library preset resolves it against whichever workspace it is used in.
See [Step presets](/workflows/end-conditions#step-presets) for the workflow map
format and how preset edits affect steps already added.

An empty step is an unfinished step. It loads and shows a warning, and the
workflow can't be started while it is enabled and empty. Run, Re-run, Continue
and Resume are refused with a message that names the steps ("Step 2 and Step 4
are empty…"; the final step counts too), and a [Dry Run](/guide/dry-run) lists
them as unfinished instead of previewing them. A step that is disabled,
skipped or already finished doesn't count. If an empty step is added while the
workflow is running and the run reaches it, the step fails with "Step N is
empty" under its [`errorBehavior`](/workflows/error-handling) (by default the
workflow stops) and is never sent to a harness or a shell. It stays in the queue
until you write it, disable it or delete it. A disabled empty step raises no
warning. **Save** lets you clear a step's prompt or script and come back to it,
but an agent's `append_step` or `edit_step` call and `ctrlyoke step edit` still
refuse an empty prompt. A workflow file you write by hand loads an enabled
empty step with the same warning, and so does a sub-workflow with no steps yet.
[`ctrlyoke validate`](/cli/ctrlyoke) fails on each of them, because it checks
that a workflow can run.

### The Run menu

The arrow beside **Run** opens more ways to send the prompt:

![The Run menu open in the prompt editor footer during an interactive step, showing Send Steer Message, Run in Parallel and Run in New Workflow](/screenshots/run-menu-steer-2078x360.png)

| Option                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Send Steer Message**  | Sends text to the live session for a running step without adding a queue step. Available for open interactive AI-CLI terminals (including a finished step's terminal that is still open) and for running headless steps on every harness (Copilot CLI 1.0.112+ outside `auto` mode, OpenCode 2.3.0+). Claude, Codex and OpenCode receive it in the current turn; Qwen, Antigravity and Copilot queue it after the current turn. Step overrides are ignored. With several live sessions, for example in a parallel group, the menu lists one **Steer Step N · Harness** item per session instead; **(after turn)** marks a queued delivery and **(finished)** a finished step's terminal. |
| **Run in Parallel**     | Starts the prompt beside the running step as a [parallel group](/workflows/parallel-steps). Its prior context resolves from before that step. Needs a running step, and `queue.maxParallelSteps` of 2 or more.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Run in New Workflow** | Starts a separate workflow with default settings and just this prompt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

`Alt+Enter` (`Option+Enter` on macOS) in the prompt editor sends the steer
message without opening the menu. With several live sessions it opens the menu
instead, so you can pick the step.

`Alt+Shift+Enter` runs the prompt in parallel, and `Ctrl+Alt+Shift+Enter` runs it
in a new workflow. On macOS, press `Option+Shift+Enter` and
`Ctrl+Option+Shift+Enter`.

Hover a disabled option to see why it's unavailable.

In a running sub-workflow's view, Workflow Properties is editable too, and Undo and Redo work on it. The settings that lock once it starts (`worktree`, and a file sub-workflow's trusted external roots) show read-only with the reason, and its name can't change. Pending steps pick up the new values. See [Editing a running sub-workflow's settings](/workflows/sub-workflow-steps#editing-running-settings).

## The steps panel

Each row shows the step's number, status, name or prompt, and any per-step
overrides. A step's status is one of pending, running, completed, failed,
cancelled, skipped or no turn started. “No turn started” means the harness
handled the submitted input itself (for example, a TUI command such as
`/config`) before an AI turn began. Disabled steps are greyed out. Parallel groups appear as a
boxed group with a **Fail Fast** toggle, and the final step sits in its own
footer at the bottom. If the final step's last pass tried to queue, edit,
remove, or reorder steps and ctrlyoke refused the call, a warning appears
above the final step's status row right away.

- Click a step to open it in the prompt editor. The output scrolls to that
  step's output, from its latest run if the step was run again.
- Click the final step to do the same. The output scrolls to its latest pass
  that has output. A pass is one run of the final step. To go to an earlier
  pass, use the [list of passes](#final-step-passes).
- Drag a pending step by its handle to reorder it.
- `Ctrl+Click` (`Cmd+Click` on macOS) adds a step to a selection, and
  `Shift+Click` selects a range, so you can enable, disable, move or delete
  several steps at once.
- `Ctrl+A` (`Cmd+A` on macOS) selects every step. Select All applies only to
  the panel you're working in: in the output pane it selects the output text,
  and elsewhere on the dashboard it selects nothing.

Some workflows are read-only. You can still scroll the list and click a step or
the final step to jump to its output. You can also copy from a step's menu and
open a sub-workflow. What else works depends on why it is read-only:

- **Another process owns the run** (the CLI, `ctrlyoke server` or another VS Code
  window): clicking does not open a step in the prompt editor, and you cannot
  select or change steps.
- **A deleted workflow, the commit message workflow, or an
  [inline workflow](/workflows/sub-workflow-steps#editing-an-inline-workflow)
  whose step has started**: the list is also dimmed.
- **A read-only sub-workflow run**: you can still open and select its steps, but
  you cannot change them.

### Reasoning effort {#step-reasoning-effort}

Once a prompt step starts, its row shows the reasoning effort next to the
harness and model. The final step shows it when you expand it.

| Label                           | Meaning                                                       |
| ------------------------------- | ------------------------------------------------------------- |
| `effort high`                   | The level ctrlyoke sent.                                      |
| `effort medium (asked high)`    | The harness reported a different level from the one sent.     |
| `effort high (not sent)`        | ctrlyoke held the level back.                                 |
| `effort high (harness default)` | No level was set, and the harness reported the one it ran at. |

The row shows nothing when there is no level to report. To set the level, see
[reasoningEffort](/workflows/yaml-format#reasoningeffort).

### Retried steps {#retried-steps}

When a prompt or script step is tried more than once, each try is called an
attempt. The step then shows a line under it, such as **Retry 3 · 4 attempts**.
While the step is running, the line shows the retry limit and a timer, such as
**Retry 3 of 5 · 0:42.0**.

- Click the arrow to list every attempt, with its time, token count, and status.
  The list stays closed until you open it.
- Click an attempt to scroll the output to it. This also opens the step in the
  prompt editor, unless the workflow is read-only.
- Click the line itself to scroll the output to the latest attempt.

A circular arrow marks an attempt that was retried without recording an error.
For example, its end condition did not pass. If you run the step again, the
list shows only the attempts of the latest run. A sub-workflow step has no
list. Use [**Runs**](#runs-of-this-step) instead. A final step that was tried
more than once in its only pass has the same list.

### Final step passes {#final-step-passes}

The final step runs again each time the queue finishes after new steps were
added. Each of these runs is a pass. Once there are two passes, expand the final
step to see a line such as **Pass 3 · 3 passes** under its details.

- Click the arrow to list every pass, with its time, token count, and status.
  A pass that was retried lists its attempts under it. Its time and tokens are
  the totals for those attempts.
- Click a pass or an attempt to scroll the output to it. This also opens the
  final step in the prompt editor, unless the workflow is read-only.
- Click the line itself to scroll the output to the latest pass.

When queue steps run after a pass, a slim divider marks where that pass belongs
in the step list. Click it to jump to that pass in the output.

A bar marks each pass whose output is on screen. A sub-workflow final step lists
its passes, but not their attempts.

### Context window bar {#context-window}

While a step runs, a thin vertical bar at the right edge of its row shows how
full the harness's context window is, with the percentage beneath it. It updates
live on every harness and changes colour as it fills, so you can stop a step
that is running away. Hover it for the token counts (and a cost estimate, unless
`ui.showCostEstimates` is off). A fold icon above the bar means the harness
compacted its context during the step. The bar is hidden when the context window
size isn't known.

### Step menu

Right-click a step (or long-press it on a touch screen) for:

![The step menu open on a completed step, listing Select All, the Copy items, Reply to Step, the output filters, Dry Run Step, Paste Step, Insert step after, Save as Preset…, Set Start Position, Disable and Delete](/screenshots/step-context-menu-1280x1118.png)

| Item                                                                               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Select All**, **Select to Here**, **Add to Selection**                           | Build a multi-step selection.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Copy Step**                                                                      | Copies the whole step, with its properties, so **Paste Step** can insert it in this or another workflow.                                                                                                                                                                                                                                                                                                                                               |
| **Copy Prompt** / **Copy Script**                                                  | Copies just the prompt text or script.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Copy Response**, **Copy Transcript**, **Copy Metadata**                          | Copies the assistant's text, the complete step transcript (thinking, tool calls, diffs and terminal output), or the step's resolved execution properties (harness, model, agent, skills, MCP servers and so on).                                                                                                                                                                                                                                       |
| **Reply to Step**                                                                  | Starts a new prompt that resumes this step's session.                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Send Steer to Step**                                                             | Sends the prompt editor's text as a [steer message](#the-run-menu) to this step's live session. Shown on a running step, and on a finished step whose terminal is still open.                                                                                                                                                                                                                                                                          |
| **End Step Early**                                                                 | On a running headless Claude Code, Codex or Qwen step: ends its current turn, keeps the output so far, marks the step succeeded and continues the workflow. Its session stays available to resume later.                                                                                                                                                                                                                                               |
| **Hide output**, **Show only this step's output**                                  | Filters the output pane.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Dry Run Step**                                                                   | Previews just this step.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Paste Step**                                                                     | Inserts a copied step after this one.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Insert step after**                                                              | Opens the [Add step menu](#add-step-menu)'s rows, adding the new step after this one.                                                                                                                                                                                                                                                                                                                                                                  |
| **Set Start Position**                                                             | Rewinds to a completed step, or skips ahead to a pending one. See [Continuing from an earlier step](#continuing).                                                                                                                                                                                                                                                                                                                                      |
| **Move to Editor**                                                                 | Loads a pending step into the prompt editor as a new prompt, with its name and properties, and removes it from the queue. Unsent prompt text it replaces is kept in [Recent Prompts](/guide/prompt-editor#recent-prompts). The action is disabled while a non-empty script draft would be replaced; save or clear that draft first.                                                                                                                    |
| **Send as Steer**                                                                  | Sends the pending step's current text as a [steer message](#the-run-menu) to another live session, including unsaved edits, then removes it from the queue. If delivery fails, it restores the step in the editor. A replaced prompt draft, or the steered prompt when a non-empty script draft is kept in the editor, is available in [Recent Prompts](/guide/prompt-editor#recent-prompts). With several live sessions, it opens a list to pick one. |
| **Move Up**, **Move Down**                                                         | Reorders a pending step.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Group with previous step**, **Group with next step**, **Ungroup parallel steps** | Builds or splits a [parallel group](/workflows/parallel-steps) from pending steps.                                                                                                                                                                                                                                                                                                                                                                     |
| **Enable** / **Disable**                                                           | A disabled step stays in the workflow but is skipped.                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Delete**                                                                         | Removes the step.                                                                                                                                                                                                                                                                                                                                                                                                                                      |

With several steps selected, the last items become **Enable N steps**,
**Disable N steps** and **Delete N steps**.

The final step's menu also has **Send Steer to Step** and **End Step Early**.
They act on the pass that is running, or on the latest pass whose terminal is
still open.

## The workflow menu {#the-workflow-menu}

Click the workflow name in the header to open the **Workflows** menu.

![The Workflows menu with two starred favorites at the top, #N run counts, and the right-click menu open on a favorite showing New Run (Don't Start), Append to Open Workflow, Export Run…, Duplicate Workflow…, the Copy items, the terminal items, Schedule…, Remove from Favorites and Delete Workflow](/screenshots/workflow-menu-1280x898.png)

- **Running** lists every workflow executing now, with Pause, Continue and Stop
  buttons on each row. Click a row to switch to it.
- Below it are your recent workflows. Starred workflows sort to the top. Click
  the star to add or remove a favorite.
- Search by name, or click the filter button for a row of filters: state,
  schedule, harness, date and **Favorites**. On a narrow screen the row scrolls
  sideways. A filter that is narrowing the list is highlighted, and **Clear** at
  the end of the row resets them.
- **Scheduled** lists workflows whose schedule has a run still to come.
  Starred workflows come first, then the soonest next run. Use the clock to edit
  or pause a schedule. A paused schedule shows a dimmed clock.
- Each workflow appears once: under **Running** while it runs, otherwise under
  **Scheduled** while it has a run to come, otherwise in your recent workflows.
  The filter row also lets you show scheduled or unscheduled workflows.
- **Running** and **Scheduled** stay pinned above your recent workflows. Click
  either section's heading to collapse it; the dashboard remembers which
  sections you collapsed.

Each row shows the workflow's step progress, its token total and estimated
cost, and its run time. Durations everywhere in the dashboard read as a clock:
`0:ss.t` (with tenths of a second) under a minute, `m:ss` under an hour and
`h:mm:ss` from an hour on. A run's time leaves out the time it spent paused.

Each time a workflow runs it creates a numbered **run**. The `#N ›` at the right
of a row opens that workflow's runs, newest first, with **Newer run** and
**Older run** buttons. When the workflow you're viewing has more than one run,
the header also shows a **Run N** badge that opens the same list. Inside an
inline workflow the badge names the run it belongs to: the parent's **Run N**
for a child run, or **Test runs** for a definition, which is part of no run and
opens its [Test runs](/workflows/sub-workflow-steps#test-run) instead.

Right-click a workflow or run for:

- **New Run (Don't Start)**: create the next run from these steps and settings
  without running it, so you can edit it first.
- **Append to Open Workflow**: add this workflow as one sub-workflow step at
  the end of the workflow you're viewing. Nothing starts; a finished run waits
  for **Continue**. Offered on every workflow except the one you're viewing.
- **Run Workflow Alongside Current Step…**: choose a workflow, or browse for a
  file, and run it as a child run beside the step running now. Offered for the run you're viewing
  while it runs; unavailable between steps, in its final step or when
  `queue.maxParallelSteps` is 1. See
  [Appending a workflow file as a sub-workflow](/workflows/sub-workflow-steps#queuing-a-workflow-file-as-a-sub-workflow).
- **Dry Run**: preview exactly what each step would send to its harness,
  without running anything. Offered only for the workflow you're viewing. See
  [Dry Run](/guide/dry-run).
- **Duplicate Workflow…**: copy the workflow's steps and settings into a new,
  independent workflow. You can pick a different **Workflow Harness** and
  **Workflow Model** for the copy, which makes it easy to run the same workflow
  on two harnesses and compare the results.
- **Copy Workflow Key**: copy the workflow's key, which another workflow's
  `priorContext` uses to import this workflow's output. See
  [Output from another workflow](/workflows/context-files#output-from-another-workflow).
- **Copy Run Directory Path**: copy the path of the run's files (its working
  copy, `events.jsonl` timeline and manifest). In the browser dashboard the path
  is on the machine running ctrlyoke. See [Run files](/reference/run-files).
- **Add to Favorites** / **Remove from Favorites**.
- **Schedule…** / **Edit Schedule…** opens the workflow's schedule view.
- **Delete Workflow** / **Delete Run**: moves it to Recently deleted. You can
  restore it from **Settings → Advanced → Run History**. A sub-workflow's child
  runs are stored inside their parent run, so they go with it (see
  [Sub-workflow steps](/workflows/sub-workflow-steps)).

### Opening a sub-workflow {#opening-a-sub-workflow}

A [sub-workflow](/workflows/sub-workflow-steps) has no row in the workflow menu.
You reach it from the step that runs it. Every workflow step row (and a workflow
`finalStep` card) ends in a **›** button that opens it in one click: before the
step has run it opens the step's definition, and once the step has started it
opens the child run (its latest attempt). With the row focused, `Alt+Enter`
(`Option+Enter` on macOS) does the same, and the row's right-click menu offers it
as **Open Workflow** or **Open Child Run**. Clicking the row itself still selects
the step for editing. In the step editor, **Edit inline workflow →** and
**View run →** lead to the same places. To open another attempt or another run's
attempt, use **Runs** (see [Runs of this step](#runs-of-this-step)).
An opened child run shows its steps, output and history like a finished run, and
you can follow it up from here (see [Following up a child run](#following-up-a-child-run)). In the parent's output, each child run a step started also has a
step header with a **›** button, followed by its state, progress, duration,
tokens, outcome and worktree result; see
[Child summary rows](/workflows/sub-workflow-steps#child-summary-rows).

A breadcrumb bar under the header shows where you are, for example
`Release — Run 7 › Verify › Smoke tests`. The first crumb is the top-level
workflow and its run; each crumb after it is one level down. **Back** returns one
level, and clicking a crumb jumps to that level. When a step ran more than once
in this run, its crumb adds the attempt (`Verify #2`) and a small menu to open
another attempt; a `finalStep` crumb names its pass (`Final Step Pass 2`) and
the menu lists the other passes. Choosing one reopens that level and closes the
levels below it, because another attempt has different nested runs.

### Runs of this step {#runs-of-this-step}

A workflow step shows a **Runs ▾** dropdown when there is a choice to make: more
than one attempt in this run (**Runs (3)**), or, for a step of the top-level
workflow, other runs of the workflow that may have run it. A step with a single
attempt and nothing else to list has only its **›** button. The dropdown opens a
list with two sections. **This run** holds every attempt of the step in the run on screen,
newest first, and every pass of a `finalStep`; the attempt the step shows by
default is marked _current_. **Other runs** holds the attempts of the same step
in the workflow's other runs, newest run first, and appears only for a step of
the top-level workflow, since a step nested deeper has no identity across runs.
On a draft only **Other runs** is offered. Choosing an entry opens that attempt.

**Delete** on an entry permanently removes that attempt's folder after a
confirmation. It cannot be undone and nothing goes to Recently deleted. The
step's definition and its other attempts stay; the step then shows its
remaining attempts, or its definition when none is left. Delete is off for an
attempt that is running or paused, and refused while the workflow runs. The
step's right-click menu also offers **Delete Child Run…** for the attempt its
**›** button opens, so a single attempt can be deleted without the list. See
[Deleting a child run](/workflows/sub-workflow-steps#deleting-a-child-run).

### Following up a child run {#following-up-a-child-run}

A file child with a recorded copy, or a child written inside its parent (an inline workflow), stays editable
while you view its run, much as a finished run does. Steps that already ran are
read-only; pending steps can be edited, dragged and deleted, **+ Add step**,
insert and the step editor's **Update** work for them, and Undo and Redo apply.
The workflow's name stays read-only, and Workflow Properties is editable except for the settings that lock once the child starts (see [Editing a running sub-workflow's settings](/workflows/sub-workflow-steps#editing-running-settings)). A file child shows this run's
copy of its file: edits and follow-ups stay in this run and never change the file.
Its copy notice explains this; a warning says when the source file changed or
is missing. A file outside the workspace, or larger than 1 MiB, is not checked,
so it shows no warning. **Re-run** of the parent reads the file again. Its
wrapper row and summary card show the copy's step count and a source marker when
needed.

The prompt box sends a follow-up to the child:

- **Append** adds the step to the child. It runs when the child next runs: when the
  parent re-enters the step, or when you continue the child.
- **Run** adds the step and continues the child directly, without its parent.
  While the parent run (in this window or another process) is executing, **Run**
  and the header's **Continue** are off with the usual "Execution is active"
  tooltip; **Append** stays on.

A stopped or failed child shows **Continue** in the header, and so does a
completed child that has a queued step still pending (add one with **Append**,
then **Continue** runs it). **Stop** stops
a child that is running on its own. Re-run, Resume, Schedule and Save stay hidden,
because they would act on the parent. When the parent has already moved past the
step, a note says that a follow-up changes the step's definition for the parent's
next run, not what the parent already used. For a file child, that note instead
says the follow-up changes only this run's copy.

Selecting a step shows it, its **›** button opens the run that step started, and
**Runs** lists its other attempts. **Test run** still works while a child run is on
screen: it tests the definition in its own Test run lineage and leaves the child
run alone. A file child offers **Test run** once its parent has read the file;
it tests this run's copy, including its follow-ups. **Edit in a new
run** in the breadcrumb bar prepares an unstarted run of the parent and reopens
the same inline workflow in it, editable; see
[Editing after a run](/workflows/sub-workflow-steps#editing-after-a-run).
Stop, steer and approvals appear only while the child is running in this
ctrlyoke window, and **Stop** stops that child only, not its parent.

### Scheduling workflows

Use the clock on a workflow row, or choose **Schedule…** from its context menu.
The workflow dropdown switches to a **Schedule** view for that workflow, the
same way `#N ›` switches to its runs; **Back** (or `Esc`) returns to where you
were. Under **Repeat**, choose **Once** (a date and time), **Daily** (a time),
**Weekly** (days and a time), **Monthly** (a day of the month and a time) or
**Custom** (a cron expression). **Next run** previews the first run, and
**Schedule** saves it. Opening the view again on a scheduled workflow lets you
change it, **Pause this schedule**, or **Remove schedule**. The **Scheduled**
section shows each workflow's next run.
Scheduled runs start a new workflow run from the beginning. A **Once** schedule
is removed after its run starts.

Custom schedules use five numeric cron fields in this order: minute (0–59),
hour (0–23), day of month (1–31), month (1–12), and day of week (0–7, where
0 and 7 are Sunday). Each field supports `*`, comma-separated values, ranges
such as `1-5`, and steps such as `*/15` or `1-30/2`. Month and weekday names
and six-field (seconds) expressions are not supported. When both day of month
and day of week are restricted, either matching field qualifies.

New schedules use the local timezone of the machine running ctrlyoke. An
existing schedule keeps its recorded timezone when you edit it from another
machine: the Schedule view shows and validates its wall-clock times in that
timezone, and the **Scheduled** section names it when it differs from your
machine's timezone. Use the switch action to keep the displayed values but
reinterpret them in this machine's timezone. Daily schedules stay at the same
local wall-clock time across daylight-saving changes. A time that falls in the
spring-forward gap runs at the first valid minute after the clock change; an
ambiguous time in the fall-back hour runs once.

The built-in scheduler runs only while VS Code or `ctrlyoke server` is running.
Missed occurrences are skipped when ctrlyoke is stopped or asleep, and a new
occurrence is skipped if that workflow is already running. For a schedule
stored in a synced state home, only the machine that created it (`hostId`) runs
it; editing the schedule on another machine transfers that responsibility.
Other machines read a schedule's times in its recorded timezone. The machine
that runs it continues using that timezone even if its own timezone changes.
If a task must run while ctrlyoke is closed, use an external cron or CI job to
call `ctrlyoke run <workflow-file>`.

## Keyboard shortcuts {#keyboard-shortcuts}

These work while the dashboard has focus. Press `Alt+Q` to see them in the dashboard, or use **View keyboard shortcuts** in **Settings → General → Accessibility**. On macOS, use `Cmd` for `Ctrl` and
`Option` for `Alt`, except in the `Enter` shortcuts, where `Ctrl` stays `Ctrl` on every platform.

| Shortcut               | Action                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `Ctrl+N`               | New blank workflow, with the cursor in its name                                        |
| `Ctrl+Shift+N`         | New workflow from a template                                                           |
| `Ctrl+Enter`           | Append the prompt in the editor and run it                                             |
| `Ctrl+Shift+Enter`     | Append the prompt in the editor without running it                                     |
| `Alt+Enter`            | Send the prompt in the editor to the running step as a steer message                   |
| `Alt+Shift+Enter`      | Run the prompt in the editor in parallel with the running step                         |
| `Ctrl+Alt+Shift+Enter` | Run the prompt in the editor in a new workflow                                         |
| `Alt+S`                | Expand or collapse the Steps panel                                                     |
| `Alt+Shift+S`          | Expand or collapse the step editor                                                     |
| `Alt+O`                | Expand or collapse the output                                                          |
| `Alt+P`                | Expand or collapse Workflow Properties                                                 |
| `Alt+Shift+P`          | Open or close the properties drawer of the prompt you're editing                       |
| `Alt+G`                | Open or close Settings                                                                 |
| `Alt+K`                | Open or close Search History                                                           |
| `Alt+X`                | Open or close the [workspace viewer](/guide/workspace-viewer) (browser dashboard only) |
| `Alt+H`                | Pick the workflow harness                                                              |
| `Alt+M`                | Pick the workflow model                                                                |
| `Alt+R`                | Pick the workflow's resume session setting                                             |
| `Alt+Shift+H`          | Pick the harness for the step you're editing                                           |
| `Alt+Shift+M`          | Pick the model for the step you're editing                                             |
| `Alt+Shift+R`          | Pick the resume session setting for the step you're editing                            |
| `Alt+L`                | [Read the last response](/guide/accessibility#read-last-response) with a screen reader |
| `Alt+Shift+L`          | [Pick a step](/guide/accessibility#read-step-response) and read its response           |
| `Alt+Q`                | Show this list of shortcuts in the dashboard                                           |

A new workflow takes no mouse at all: press `Ctrl+N`, type its name, press
`Tab` (or `Enter`) to move to the prompt editor, type the prompt and press
`Ctrl+Enter`. `Tab` out of the name also moves to the prompt editor when you
rename an existing workflow; there `Enter` just saves the name.

The `Alt` shortcuts open their picker with the current value highlighted:
the workflow ones in Workflow Properties (expanding it if collapsed), the step
ones in the prompt editor's footer. Press the same shortcut again to move to
the next option, or use the arrow keys, `Home` and `End`, or type part of a
name to jump to it. `Enter` applies the highlighted option and `Escape` closes
the picker; either way the cursor returns to where it was. The shortcuts are
left alone while the terminal has focus, where `Alt` + letter belongs to the
shell.

The panel shortcuts open a closed panel and close an open one. As with the
pickers, `Alt` acts on the workflow and `Alt+Shift` on the step you're
editing. In a narrow layout, `Alt+S` and `Alt+P` slide the Steps and Workflow
Properties panels in and out. `Alt+Shift+P` expands a collapsed step editor
to show the drawer, and does nothing when the editor holds a script or
workflow step or several steps are selected. Every dashboard shortcut that
opens a panel or picker uses `Alt`, so VS Code's and the browser's own
`Ctrl`/`Cmd` shortcuts, such as `Ctrl+,` for VS Code's settings, keep
working while the dashboard has focus.

## Related

- [The output pane](/guide/output)
- [Dry Run](/guide/dry-run)
- [File changes and undo](/guide/file-changes)
- [Workspace viewer](/guide/workspace-viewer)
- [Workflow properties panel](/workflows/properties-panel)
- [Parallel steps](/workflows/parallel-steps)
- [Error handling](/workflows/error-handling)
- [Settings](/guide/settings)
- [Commands](/reference/commands)

### Sub-workflow attention

A badge beside a running workflow’s state shows when a sub-workflow is waiting for input, paused, or failed. Hover over it to see what needs attention. Waiting for input includes pending approvals and awaiting-input hooks when those notifications are enabled.
