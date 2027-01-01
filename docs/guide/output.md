# The output pane

The output pane shows everything each step produced: the harness's replies and
reasoning, the commands and tools it ran, the files it changed, and the result
of each script and end condition. It sits above the prompt editor in the
dashboard, with a **Terminal** tab beside it for interactive sessions.

![The output pane of a six-step run, with the steps panel collapsed to a rail of step chips and the properties panel collapsed. The find bar is open on "pagination" at match 51 of 73, the toolbar reads "View 6 changes", an Edited README.md row shows its diff side by side with an Undo button, and the minimap runs down the right edge](/screenshots/output-pane-find-diff-1600x1000.png)

## What a step's output contains

Each step's output starts with a header row: the step number and name, and
its harness and model. The step's start time is under **Details** in the
right-click menu. The same Details list the reasoning effort the step ran at:
the level ctrlyoke sent, such as `effort high`. If the harness reported a
different level, it adds that one too, as in `effort medium (asked high)`. If
ctrlyoke held the level back, it shows `(not sent)`. See
[reasoningEffort](/workflows/yaml-format#reasoningeffort). Below it, in the order they happened:

| Block                     | What it shows                                                                                                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Replies                   | The harness's text, rendered as Markdown. File paths and references are links; click one to open it.                                                                                                              |
| **Thinking** / reasoning  | The model's reasoning, dimmed and indented, when the harness reports it. The label comes from the harness, and shows a token count, or "encrypted" when it is hidden.                                             |
| Commands                  | Each shell command with its exit code and result.                                                                                                                                                                 |
| Tool calls                | Tools the harness called, including MCP tools (see [Tool calls](#tool-calls)).                                                                                                                                    |
| File operations           | Files the harness read, edited, wrote or deleted. Changes have a diff and an **Undo** button (see [Diffs](#diffs)).                                                                                               |
| **User message**          | A steer message you sent to the running step.                                                                                                                                                                     |
| Script and condition rows | A script step's or condition's output, and its verdict: **Passed**, **Failed** or **Errored**, the comparison, and what happens next.                                                                             |
| Stats                     | Context window use, tokens, an estimated cost, the session ID, the duration, and **Copy response** (**Copy output** for a script step). See [Reading a step's token counts](/guide/usage-and-stats#token-counts). |

A banner at the top names the run, when it started, how long it has run, its
state, and its token total. It scrolls away with the output; click its pin to
keep it at the top of the pane instead, and click again to unpin it. While you look at an earlier
run of a workflow that is running now, the banner has a **Back to Live** link.
When a run stops or fails, the banner updates in place with why it ended (including
a usage-limit reset time when known) and a copyable `ctrlyoke continue` command or
next step. For a run in a [worktree](/workflows/worktrees), the banner also shows the
worktree and whether its changes were merged.

Each step header is a single line: a long step name, then the model name, is
shortened with `…`, and hovering the title shows all of it. In a narrow pane
the harness and model appear only in that tooltip.

When one step fills the pane and you scroll past its header, the header and
the first line of its prompt (or a script's directory and command, or a
workflow step's state) stay at the top, under the banner. When you scroll back to the real header, the
stuck copy is replaced by it. Scrolling up from the next step, the header slides
down into place as that step leaves the bottom of the pane. For a parallel group, the group's header stays
instead, with the members whose output is on screen underlined. Click the pin on
any step header to turn this off for every step, and click it again to turn it
back on.

The steps panel marks the steps whose output is on screen with a bar beside
their step numbers, so you can see where you are in a long workflow even when
the minimap's thumb covers several markers. When the panel is collapsed to its
rail of chips, those chips get a brighter number and a bar inside their left
edge. The final step is marked the same way while any of its passes is on
screen. Once it has run more than once, its row also names the pass you are
reading (for example "Pass 1" beside the current "Pass 3"), and its chip shows
that pass's number.

As you scroll the output, the steps panel scrolls too, to keep the step you are
reading in view. If you scroll the panel until that step is out of sight, the
panel stays where you put it, and follows again once the step is visible.

While a run is live, a pane at the bottom follows new output, and scrolling up
stops that until you return to the bottom. When you add a step to a finished
run, the output scrolls to the new step if you are at or near the bottom.
Otherwise it stays where you scrolled it.

## The toolbar

| Control                                       | What it does                                                                                                                                                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **−** / **+**                                 | Change the output font size (10–24 px, saved as `ui.outputFontSize`). On the **Terminal** tab they change `terminal.fontSize`.                                                                                                                                                                    |
| **Filter**                                    | Opens the filter drawer. While a filter is on, the icon is filled and a badge counts the kinds of filter in use. See [Filtering output](#filtering-output).                                                                                                                                       |
| **View N changes**                            | Opens every file the run changed. See [File changes and undo](/guide/file-changes).                                                                                                                                                                                                               |
| **Find in output**                            | Opens the find bar. See [Finding text](#finding-text).                                                                                                                                                                                                                                            |
| **Collapse all diffs** / **Expand all diffs** | Collapses or expands every file diff in the output at once.                                                                                                                                                                                                                                       |
| **Export output to markdown**                 | Exports the output as a Markdown file. See [Copying and exporting](#copying-and-exporting).                                                                                                                                                                                                       |
| **Focus mode**                                | Hides the header, side panels and phone footer so the output and step editor fill the dashboard, and you can read and reply without leaving it. Collapse the editor for output alone. Press `Esc` outside the editor, or click the button again (it stays on the collapsed output bar), to leave. |

On a narrow dashboard, some controls show only their icon. Narrower still, the font size buttons are hidden, and **Filter output**, **Find in output** and **Export output to markdown** move into a **…** menu at the right of the toolbar. **Filter output** stays in the toolbar while a filter is on, so you can always see that some output is hidden. When the output pane is narrower again, **View N changes** and **Collapse all diffs** / **Expand all diffs** move into that menu too, above a divider. **Focus mode** always stays in the toolbar.

## The minimap {#minimap}

The narrow rail down the right edge is both a map of the output and its
scrollbar.

- Drag the thumb to scroll, or click anywhere on the rail to jump there.
- Each step has a marker at the point where its output starts. Click a marker to
  jump to that step. Steps too close together to tell apart share one larger
  marker.
- Hover a marker (or tap it on a touch screen) for a popup with the step's name,
  **Hide** / **Show** for its output, and a link to the step's file changes.
- `Alt+Click` a marker to show only that step's output.
- File edits appear as red and green marks: a thin line for a collapsed diff, or
  bands lined up with the rows of an expanded one.
- [Bookmarks](#bookmarks) appear as small colored flags.

## Bookmarks {#bookmarks}

Bookmark a part of the output to get back to it with one click. For example, an
AI step lists commands for you to run by hand. While you work through the first
one, the conversation grows and the list scrolls away.

Right-click the reply, command, or other item (press and hold on a touch
screen), and choose **Bookmark Event**. It is saved at once, in orange, and named
after its first line, command, file path, or tool name. It gets a colored
outline in the output and a flag on the minimap.

- **Go back:** click the flag. Hover it to see the name. If the item is hidden
  or filtered out, its flag is dimmed, and clicking it shows the item first.
  Flags that are close together merge into one. Click it for a list of names.
- **Change it:** right-click the item and open **Bookmark Event**, or click **…** in
  the flag's popup. Choose **Rename**, **Color**, or **Remove**.

You can bookmark replies, thinking, commands, tool calls, file operations, and
questions from the AI. You can't bookmark other lines, such as step headers,
prompts, your steer messages, status messages, script results, or stats. Text
that is still arriving may have to wait; the disabled menu item's tooltip says
why. To bookmark something in a
[sub-workflow's](/workflows/sub-workflow-steps) output, open the child run
first.

Bookmarks are saved with the run, up to 500 for each. Continuing the run keeps
them. Running the workflow again starts with none. They are included when you
[export the run](/guide/export-import#share-a-run).

## Finding text {#finding-text}

Press `Ctrl+F` (`Cmd+F` on macOS), click **Find in output**, or right-click the
output and choose **Find in Output**. In the prompt editor, `Ctrl+F` opens the
editor's own find instead.

The find bar searches the whole output, including file diffs, and shows the
match count (for example **1 of 13**). Each match you move to is scrolled into
view. In very large runs, tool calls, tool results, commands and file edits
load as you scroll and show **Loading…** while they arrive. Find shows an
approximate count (**≈**) until matches in unloaded output are confirmed.

| Key or button                                    | Action                         |
| ------------------------------------------------ | ------------------------------ |
| `Enter`, `F3`, or **Next match**                 | Next match                     |
| `Shift+Enter`, `Shift+F3`, or **Previous match** | Previous match                 |
| **Match case**                                   | Toggle case-sensitive matching |
| `Esc`                                            | Close the find bar             |

Opening a result from **Search History** loads that run with the find bar
already set to your search. If you had hidden the attempt it came from, only
that attempt is shown again. A result from a
[sub-workflow step](/workflows/sub-workflow-steps), or one that belongs to no
attempt, shows the whole step.

## Hiding steps {#hiding-steps}

Hide the output of steps you don't need, so the rest is easier to read. A hidden
step stays in the steps panel with its status and progress; only its output is
hidden.

- Click the eye icon on a step's output header (**Hide output for this step**). If
  the step has several attempts, the eye hides only that attempt (**Hide this
  attempt**).
- Right-click a step in the steps panel and choose **Hide output** or **Show
  only this step's output**.
- Use **Hide** in a minimap marker's popup, or `Alt+Click` the marker to show
  only that step.

The **Filter** button in the toolbar then shows a badge. To bring the output
back, use **Show** on the hidden step's line, in a marker popup or in the step
menu, or open **Filter** and click **Clear all**. The **Steps** list in the
[filter drawer](#filtering-output) hides and shows steps the same way. A hidden
step keeps one hidden row for each attempt. Click **Show** on a row to bring
back just that attempt.

**Hide output** and **Show only this step's output** always act on the whole
step, every attempt included. The minimap dims a step's marker only when the
whole step is hidden.

## Filtering output {#filtering-output}

To narrow the output by more than step, click **Filter** in the toolbar. The
filter drawer opens on the right side of the output, beside the minimap, so you
can watch the output change as you tick boxes. Press `Esc` or click **Filter**
again to close it. Closing it keeps your filters.

The drawer has these sections:

- **Event types**: a checkbox for each kind of event, grouped as File,
  Execution, Conversation, Script, and Run, with the number of events of that
  kind. Clear a box to hide that kind. **Only** (on hover or focus, and always
  on a touchscreen) shows that kind alone, and the checkbox beside a group's
  name hides or shows the whole
  group. **Reset** shows every kind again. These are the same kinds as in
  [history search](/guide/history).
- **Subagents**: shown when the run has subagents. **All**, **Main agent** and
  **Subagents** choose whose output you see. Below them, each subagent has a
  checkbox, a state dot, its name and its number (for example `#3`), and an
  **Only** button. Click a name to scroll to its card in the output.
- **Sub-workflows**: shown when the run has [sub-workflow](/workflows/sub-workflow-steps)
  steps. Clear a checkbox to hide that attempt's live or latest output. The
  checkbox beside the heading hides or shows all of them.
- **Steps**: the same step checkboxes as [Hiding steps](#hiding-steps). Steps
  with several attempts have nested checkboxes for each attempt, in output
  order. A mixed step checkbox means some attempts are visible. Click it to
  show all attempts. The footer counts hidden steps and attempts separately.

The footer shows **Showing N of M events** and **Clear all**, which turns off
every filter.

Errors, approval requests, and questions waiting for your answer are never
hidden. Each step still shows its header, so you can tell where output came from.

### Hidden events

Events you filter out are not deleted. Each run of hidden events becomes one line,
for example **12 hidden · Bash 5 · File Edit 4 · Tool 3**, so you can see what
is there and that more is arriving while the step runs. Click **Show** on a line
to reveal those events in place, and **Hide** to fold them away again.

Opening a [history search](/guide/history) result that is hidden opens only the
hidden line that holds it. Your filters stay as they are.

### Hiding one event {#hiding-one-event}

Right-click an event (press and hold on a touch screen) to hide it without
opening the drawer:

- **Hide Event** hides only that event, in the run you are viewing. It leaves a
  line such as **Hidden Bash event**, with a **Show** button. Events you hide
  this way each keep their own line, even next to each other.
- **Hide All Bash Events** (named after the event's type) clears that type under
  **Event types**, so it applies to every run.

On a hidden line, the menu has **Show Event** or **Show Events** instead. On an
event you revealed from a filtered line, **Show All Bash Events** turns its type
back on.

### Hiding a subagent {#hiding-a-subagent}

Each subagent has a **Hide output** button on its [spawn card](#tool-calls) and a
**Hide** button on the **Subagent:** label above its output. Either one hides
that subagent's events, and any subagents it started, and keeps the card. The
hidden output becomes a line that reads **Subagent: name · hidden** with a
**Show subagent** button. When one card started several subagents, each has its
own **Hide** and **Show**, and **Hide output** on the card hides all of them.
In a narrow pane, a hidden line with a subagent's name takes two lines: the name,
then the hidden events.

### Sub-workflow output

A [sub-workflow step](/workflows/sub-workflow-steps#child-summary-rows) shows a
child run's **Live output** or **Latest output**. Click **Hide** beside that
label to hide the output and keep the child's header and summary. The label then
reads **· hidden**, and **Show** brings the output back. Event type and subagent
filters don't change this output. To filter a child's own output, open the child
run, where each run has its own filters.

### What is saved

Event types apply to every run, and they are saved as the
`ui.outputHiddenEventKinds` setting, so they stay after a reload and in the
browser dashboard too. You can also change it in **Settings → General**. Hidden
steps, subagents, single events, and sub-workflow output apply to the run you are viewing and
are forgotten when you switch to another run. **Clear all** clears both.
[Copying and exporting](#copying-and-exporting) follows these filters.

With a filter on, the find bar searches only what is shown. If it finds nothing,
it says **Filtered: matches may be hidden**, with a **Clear filters** link.

## Copying and exporting {#copying-and-exporting}

A prompt step's **response** is the assistant's text. A script step has no
assistant, so it has **output** instead: its stdout and stderr. A step's
**transcript** is everything it produced: the prompt, thinking, tool calls and
results, diffs, commands, and terminal output. For a script step, that's its
command and output.

Each command below is named after the step it copies from. On a script step,
**Copy Response** reads **Copy Output**, and **Copy Step Response** reads
**Copy Step Output**.

- Drag across the output to select text, then copy it. The output scrolls when
  you drag past its top or bottom edge, and the selection stays while you
  scroll. It can cover up to 1,000 items; past that it is cleared.
- **Copy response** at the end of each step copies that step's response. The
  step menu offers **Copy Response** and **Copy Transcript**.
- Right-click the output for:
  - **Copy**: the selected text.
  - **Copy Event**: the full text of the event under the pointer, including
    output that is collapsed. A command copies with all of its output, a file
    edit as a diff, and a tool call with its parameters and result.
  - **Bookmark Event**: saves a [bookmark](#bookmarks) on the item under the
    pointer, or changes the one it has.
  - **Hide Event** and **Hide All … Events**: see
    [Hiding one event](#hiding-one-event).
  - **Copy All Responses**: every step's prompt and response, in order, so the
    responses read in context. Tool calls, thinking and diffs are left out.
    Script steps contribute their command and output. Hidden steps are
    skipped, and the item says how many. A step contributes its last attempt
    that isn't hidden.
  - **Copy All (filtered)**: replaces **Copy All Responses** while an
    [event type, subagent or sub-workflow filter](#filtering-output) is on,
    while an [event is hidden](#hiding-one-event), or while some of a step's [attempts are hidden](#hiding-steps). It copies only what the output shows, so anything the filters hide is left
    out. Events you revealed with **Show** are copied.
  - **Copy Step Response** and **Copy Step Transcript**: the step under the
    pointer, taken from its last attempt that isn't hidden.
  - **Details**: when the line under the pointer started, how long it took
    and which step it belongs to. On a step header, it also lists the
    attempt, harness, model and changed files. Choose a line to copy it, or
    **Copy Details** to copy them all.
- For whole-run transcripts, use **Export output to markdown**.
- **Export output to markdown** opens **Export Output**, with these options:
  - **Include CLI command**: the command each prompt step ran.
  - **Include metadata**: step headings, token stats, session IDs and
    separators. Clear it for a clean conversation history.
  - **Step range**: for example `1,3,5-10`. Leave it blank to export every step.
    When steps are hidden, the range starts with the visible steps.
  - **Apply output filters**: appears when an
    [event type, subagent or sub-workflow filter](#filtering-output) is on, or
    an event or attempt is hidden, and is checked by default. It leaves hidden events out
    of the export. A hidden attempt is left out with its condition scripts and
    the status messages about it. Events you
    revealed with **Show** are still left out, because **Show** only changes
    the view. Clear the box to export everything.

  Choose **Export** to save the markdown to a file (**Download** in the
  browser dashboard), or **Copy to Clipboard** to copy it instead.

  In VS Code, **Export** asks where to save the file. In the browser dashboard,
  **Download** saves it through the browser.

## Collapsed tool output

Long results are collapsed to a few lines so one command doesn't push the rest
of the output off screen.

- **Show full output** (or **Show full error**) above a result expands it. While
  expanded, the toggle sticks to the top of the pane so you can collapse it
  from anywhere inside a long result. A collapsed result ends with a note of how
  many lines are hidden.
- **Show full command** expands a long command line.

The number of lines shown before a result collapses is **Collapsed tool output
lines** in **Settings → General** (`ui.collapsedToolOutputLineCount`, default
3).

A script's output (a script step, a pre-condition or an end condition) shows
its last 30 lines, while it runs and after it finishes. **show full output**
below it expands it to every line, and **show less** collapses it again.

## Tool calls {#tool-calls}

A tool call shows the tool's name with its key parameters. For an MCP tool the
name reads **MCP: server.tool**. Click the expand button in the header to show
every parameter, and **Show full output** to see the whole result.

Calls to ctrlyoke's own MCP server, such as appending a step or reading another
step's output, are shown as a summary of what happened. Click **Raw** on one to
see the underlying call and its result. See [Dynamic workflows](/workflows/dynamic-workflows)
and [MCP tools](/reference/mcp-tools).

A web search made with the harness's own search tool reads **Web search:**
followed by the query, and **Show full output** shows the answer and the sources
the harness reported. Codex's web tool can also open a page (**Open page:**) or
search within one (**Find in page:**); Codex does not record what those
returned, so their rows show only the heading.

Each subagent call has a dedicated **Subagent:** card showing the agent and its
live progress. The prompt it was given and the response it handed back start
collapsed, because the agent's own activity below the card already shows the
work; click **Show prompt** or **Show response** to read them. Find opens either
section when a match is inside it. A background agent's report appears with its
own activity instead of on the card. Child activity is indented under its spawn card, and
each run of it is labelled **Subagent:** with the agent's description, so
parallel agents remain distinguishable.

## Diffs

Every file the harness edited or wrote has a diff in the output. Click **Show
diff** to expand it; the toggle also says roughly how many lines it holds. Use
**Collapse all diffs** in the toolbar to fold them all again.

- When the output pane is at least 1024 px wide, diffs are side by side: the old
  file on the left and the new one on the right. Narrower panes show a single
  inline diff. Collapse the steps panel or Workflow Properties, or use **Full
  screen**, to get the wider layout.
- Changed words within a line are highlighted, and code is syntax-highlighted.
- Unchanged lines between changes are folded when ctrlyoke has the whole file.
  Click **Show N hidden lines** (or **Show all**) in the fold to expand them.
- Long lines wrap unless you turn off `ui.wordWrap`.

The **Undo** button on a file operation puts that one file back. To review or
undo a whole step or run, use **View N changes**. Both are covered in
[File changes and undo](/guide/file-changes).

## Step colours {#step-colours}

**Step identity colors** in **Settings → General** (`ui.stepColorMode`) adds a
coloured bar to each step in the steps panel and down the left edge of its
output, so you can tell steps apart at a glance:

| Value       | Colour                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **None**    | No identity colour; the bar shows the step's status (the default).                                                                                         |
| **Harness** | Each harness's colour. Change them under **Settings → Workflow Defaults** (`ui.harnessColors`). Parallel members on the same harness get distinct colours. |
| **Unique**  | A different colour for every step.                                                                                                                         |

A step's own `color` field overrides **Harness** and **Unique**. With **None**,
no identity colours are shown at all.

## Related

- [The dashboard](/guide/dashboard)
- [Screen readers and dictation](/guide/accessibility): what a screen reader
  announces during a run, and how to move through the output by step
- [File changes and undo](/guide/file-changes)
- [Dry Run](/guide/dry-run)
- [Settings reference: `ui`](/reference/settings#ui-stepcolormode)
