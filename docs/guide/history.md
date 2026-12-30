# Run history and search

Every time a workflow runs, ctrlyoke keeps the run: its steps, settings, output,
file changes and script results. This page covers searching that history,
getting back to a run, and how long runs are kept.

## Search History {#search}

Open the **Search History** drawer with the magnifier button in the header,
`Alt+K` (`Option+K` on macOS) while the dashboard has focus, or the
**ctrlyoke: Search ctrlyoke History** command. It searches every run in this
workspace's history.

![The Search History drawer searching for "per IP". The filter row shows Response, All Harnesses, All Outcomes, Any time, Path, and an "Only notes tagging and search api" scope, with a Clear button. Below it, "8 results (filtered)" lists responses from the rate limiter middleware runs on Claude Code, Qwen Code, OpenCode, and Codex, each with a Response badge and a snippet around the match](/screenshots/history-search-2560x1600.png)

Type at least two characters. Results update as you type.

Each result shows:

- the workflow name, the run number and when the run started;
- a badge for the kind of event that matched, such as **Prompt**, **Response**,
  **Thinking**, **Bash**, **File Edit**, **Tool**, **MCP Tool** or **Script**;
- the part of the event that matched: `content`, `output`, `diff`, `path`,
  `command`, `response` or `error`;
- which step it came from, and a snippet around the match.

Each result is one matching event, not one occurrence. A response that mentions
your search term ten times is one result; the ⓘ beside the count says so too.
The count is marked with `+` (for example **74+ results**) while ctrlyoke has
not scanned far enough to know the exact total; scrolling down loads more.

### Opening a result

Click a result, or press `Enter` to open the first one. The drawer closes, the
run opens in the [Output](/guide/dashboard#layout) pane, and the output find
bar is filled in with your search, so every occurrence in that run is
highlighted, starting at the step that matched. A step can run more than once,
for example when it is retried. The result opens at the attempt it came from.
If you had hidden that attempt's output, it is shown again, and the step's other
hidden attempts stay hidden. A result from a
[sub-workflow step](/workflows/sub-workflow-steps), or one that belongs to no
attempt, shows the whole step. Press `Esc` to close the drawer without opening
anything.

From the opened run you can use the run controls as usual, for example
**Re-run** it or [continue it from an earlier step](/guide/dashboard#continuing).

### Filters

The filters sit in one row of buttons under the search box. On a narrow screen
the row scrolls sideways. A filter that is narrowing the results is
highlighted, and **Clear** at the end of the row resets them all.

| Filter              | What it limits                                                                                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Events**          | Event kinds, grouped as File (read, write, edit, delete), Execution (Bash, CLI command, terminal output, tool, MCP tool, web search), Conversation (including steer messages and questions), Script, and Run status. |
| **Harnesses**       | The harness that ran the step.                                                                                                                                                                                       |
| **Outcomes**        | The run's state, such as completed, stopped or error.                                                                                                                                                                |
| Date                | **Any time**, **Last 7 days**, **Last 30 days**, **Last month** or a **Custom range**.                                                                                                                               |
| **Path**            | Events that touched a file whose path contains this text.                                                                                                                                                            |
| **Only _workflow_** | Just the workflow you are viewing. Shown only while a run is open.                                                                                                                                                   |

### Deep search and regex

Two toggles at the right end of the search box change how it searches. Both
can make a search slower.

- **Regex search** (`.*`): treats the search as a case-insensitive regular
  expression. The output find bar searches for plain text, so when you open a
  regex result it may not highlight the matches.
- **Deep search** (the database icon): by default, search looks at the first
  2,000 characters of each event's text. A term that only appears later in a
  long output can be missed. Deep search re-reads the matching runs from disk
  to find it.

### The search index

Search uses an index that ctrlyoke keeps beside your run history. After a large
history change it is rebuilt once, and the drawer shows **Rebuilding search
index** with a progress bar until it finishes. While the index catches up you
may see **Index updating** or **Using fallback search** next to the result
count.

[`runs.historySearchCacheMb`](/reference/settings#runs-historysearchcachemb)
(default 320) sets how much memory ctrlyoke may use to keep recently searched
runs ready. Set it to `0` to turn the cache off.

The CLI can search the same history: see
[`ctrlyoke history search`](/cli/ctrlyoke#ctrlyoke-history-search).

## Getting back to a run

Click the workflow name in the header to open the **Workflows** menu, which
lists recent workflows and each one's numbered runs. When a workflow has more
than one run, the **Run N** badge in the header opens the same list. See
[The workflow menu](/guide/dashboard#the-workflow-menu).

A finished, stopped or paused run can be continued from an earlier step, or have
steps added to it. See [Continuing from an earlier step](/guide/dashboard#continuing).
From a terminal, the same operations are
[`ctrlyoke rerun`](/cli/ctrlyoke#ctrlyoke-rerun),
[`ctrlyoke append`](/cli/ctrlyoke#ctrlyoke-append) and
[`ctrlyoke continue`](/cli/ctrlyoke#ctrlyoke-continue).

Runs imported from a bundle show an **Imported** badge with their source in its
tooltip. Output recorded before the import is read-only; output from later
execution remains undoable.

## Runs started somewhere else {#external-runs}

The dashboard also shows runs that the [CLI](/cli/), [`ctrlyoke server`](/cli/server),
or another VS Code window is executing in the same workspace. They appear in the
Workflows menu's **Running** list with a **CLI**, **Server**, or **Other VS Code
Window** badge, and their output streams in live.

You can watch such a run but not edit it. A banner reads **Read-only — workflow
is running via ctrlyoke CLI** (or **ctrlyoke server**, or **another ctrlyoke
window**), and the editing controls are disabled. The header's **Stop** button
still works: it stops the run in the process that owns it.

![A two-step script workflow started with ctrlyoke run, mirrored in the dashboard. A salmon banner under the header reads "Read-only — workflow is running via ctrlyoke CLI", step 1 (Build) has passed, step 2 (Integration tests) is running, and the editing controls are greyed out](/screenshots/cli-run-read-only-banner-3200x1500.png)

## Where runs are stored

By default run history lives in your home folder, under
`~/.ctrlyoke/projects/`, not in the workspace. To keep it in
`<workspace>/.ctrlyoke/` instead, set
[`storage.runHistoryLocation`](/reference/settings#storage-runhistorylocation) to
`workspace`. It is a user-only setting and takes effect after a window reload.
Existing history isn't moved: the other location shows up as a separate
history, and switching back brings it back. The search index, Recently deleted
runs and saved usage move with this setting.

For the files inside each run, see [Run files](/reference/run-files).

### Exporting a run {#export}

See [Exporting and importing runs](/guide/export-import) to share a run bundle
or move a pending run to another machine.

### Changes made outside ctrlyoke {#changes-made-outside-ctrlyoke}

In `workspace` mode, a run's definition sits where any agent that can write to
the workspace can edit it, including a pending step's scripts and tool
permissions. Use that mode only with agents and repositories you trust.

ctrlyoke keeps a record of every definition it writes, under
`~/.ctrlyoke/projects/` in both modes, and compares each run file with it:

- **A running workflow ignores the change.** It keeps the definition ctrlyoke
  last wrote, puts it back in the file, and shows a warning on the current
  step, which also stays in the run's history.
- **Any other run becomes read-only.** A banner reads **Definition changed
  outside ctrlyoke** and names the steps and fields that changed. The run
  can't be run or edited until you choose **Restore**, which puts back the
  definition ctrlyoke last wrote, or **Accept change**, which trusts the file
  as it is. From a terminal, use
  [`ctrlyoke step restore-definition`](/cli/ctrlyoke#ctrlyoke-step-restore-definition)
  or
  [`ctrlyoke step accept-definition`](/cli/ctrlyoke#ctrlyoke-step-accept-definition).

- **In `workspace` mode, a run ctrlyoke has no record of is read-only too.**
  This is a run created by something other than ctrlyoke, or copied in from
  another machine, for example by a `git pull` of a committed
  `.ctrlyoke/.runs` folder. The banner reads **ctrlyoke has no record of
  writing this run**. There is nothing to restore, so choose **Accept run** if
  you trust it, or delete it. In the default mode such a run is trusted, so
  runs started by a window or CLI still on an older ctrlyoke keep working.

The runs already in your history when ctrlyoke first started keeping this
record are trusted. History synced between machines in the default mode
carries its record with it. A run's record is kept while the run is in
Recently deleted and removed once the run is deleted for good.

## How long runs are kept

History is always on, and by default every run is kept.

- [`runs.maxRuns`](/reference/settings#runs-maxruns) caps the number of runs
  kept **per workflow**. When a new run starts, that workflow's oldest runs are
  deleted permanently, definition and output together. They don't go to
  Recently deleted. Running runs, and runs another workflow uses as prior
  context, are kept, so the count can briefly go over the limit. `-1` (the
  default) means unlimited.
- Deleting a run or workflow yourself, from the Workflows menu or with **Clear
  all history…**, moves it to **Recently deleted**. It stays there for
  [`storage.trashRetentionDays`](/reference/settings#storage-trashretentiondays)
  days (30 by default). From a terminal,
  [`ctrlyoke history delete`](/cli/ctrlyoke#ctrlyoke-history-delete) does the
  same for one run or a whole workflow.

To restore a deleted run, open **Settings → Advanced**, find **Run History**,
and click **View** next to **Recently deleted**. Each entry has a **Restore**
button, and a **Delete** button that asks before deleting it for good. From a terminal, use
[`ctrlyoke history trash`](/cli/ctrlyoke#ctrlyoke-history-trash).

## Related

- [Dashboard tour](/guide/dashboard)
- [File changes and undo](/guide/file-changes)
- [Settings](/guide/settings)
- [Run files](/reference/run-files)
- [Investigating a run](/troubleshooting/investigating-a-run)
