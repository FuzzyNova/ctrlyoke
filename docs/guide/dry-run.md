# Dry Run

A Dry Run shows exactly what a workflow would do, without running anything: the
command each step would start, the prompt payload it would send, the files
ctrlyoke would write along the way, and any problems it can already see. Use it
to check a workflow before you spend tokens on it, or to copy a step's command
and run it yourself.

![The Dry Run Overview for a six-step workflow on six harnesses. The Workflow summary lists 6 steps, 88.6K payload bytes, a 23.4K token estimate, 21 workspace mutations, the harnesses and the source path; Workflow diagnostics reads "No workflow diagnostics"; and the Workflow timeline shows step 1's payload, its internal changes, a highlighted workspace-wide write-or-update of .qwen/settings.json, and its command](/screenshots/dry-run-overview-2560x1600.png)

The preview uses the workflow as it is in the dashboard, including edits you
haven't saved. If you change the workflow while the Dry Run is open, a banner
reads **Definition changed** with a **Refresh** button.

For an unstarted inline workflow, expand its preview and choose **Edit inline workflow →** to edit it.

## Opening a Dry Run

| From                                                                           | Previews                                                                                                           |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Right-click (or long-press) the workflow name in the header, then **Dry Run**  | The whole workflow                                                                                                 |
| Right-click a step (or long-press it) and choose **Dry Run Step**              | That step                                                                                                          |
| The telescope button on the **Validation** tab of the prompt properties drawer | The step in the prompt editor. A new, unqueued prompt is previewed as if it were added to the end of the workflow. |

The workflow menu offers **Dry Run** only for the workflow you're viewing,
because the preview includes your unsaved edits. It is unavailable for a
deleted workflow and for one ctrlyoke manages itself, such as commit message
generation.

## The Overview

A whole-workflow Dry Run opens on **Overview**. A rail on the left lists
**Overview** and every step, with its harness icon and a coloured dot if the
step has a diagnostic. On a narrow dashboard the rail becomes a dropdown.

The Overview has these sections:

- **Workflow summary**: the number of steps, the total payload bytes and token
  estimate, the number of workspace mutations, the harnesses used, and the
  workflow's source path.
- **Worktree**, for a workflow that runs in a [worktree](/workflows/worktrees):
  the mode, branch and base, where the setting came from, and the working
  directory. It says so if the run won't use a worktree, and why.
- **Workflow diagnostics**: problems found in the workflow, such as a property
  a harness doesn't support.
- **Unfinished steps**: an enabled step with no prompt or script text. It has
  no preview, because a run can't start while it is pending. See
  [The Add step menu](/guide/dashboard#add-step-menu).
- **Workflow timeline**: for each step, in order, what it will do. Parallel
  groups are boxed, with their `failFast` setting and how many members will run
  at once.
- **Harness compatibility report**: how the workflow fares on each harness
  installed on this machine.

### The timeline

Each step in the timeline lists:

| Entry                                | Meaning                                                                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Payload** — files and bytes        | The prompt and context the step sends. **View in Payload tab** opens it.                                                                                                    |
| **N internal changes**               | Files ctrlyoke writes under `.ctrlyoke/temp`, such as the prompt file and per-step hook settings. They are removed after the run. Click to list them.                       |
| A highlighted path with an operation | A **workspace-wide side effect**: a file outside `.ctrlyoke/temp` that ctrlyoke will create or update, such as a harness's settings file. It names the keys it merges into. |
| **Command**                          | The program the step starts, and its working directory. **View in Command tab** opens the full command.                                                                     |

See [Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes) for why each
harness needs the files it does.

## A step's tabs

Select a step in the rail, or open **Dry Run Step**, to see that step's detail.
Its header shows the step's name, harness and number, above four tabs:

| Tab            | What it shows                                                                                                                                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Summary**    | The resolved execution: harness and version, model, execution mode, continuation, whether a session exists, permission mode, granted secrets (names only), MCP servers and the step's token contribution. Then the step's diagnostics and timeline. |
| **Command**    | The full command line, then the executable, working directory, arguments, the names of the environment variables passed, and the native permission arguments.                                                                                       |
| **Payload**    | The categorized payload, in the order it is sent, with the bytes and tokens of each part. Long parts are collapsed; click to expand. Referenced files are listed by path, because the harness reads them itself.                                    |
| **Conditions** | The step's pre-conditions and end conditions, and its retry settings: maximum attempts, backoff and error behaviour.                                                                                                                                |

A badge on the **Summary** tab marks the step's most severe diagnostic, and a
shield on the **Command** tab is coloured by the step's permission mode.

![The Command tab of step 2, "plan", on Claude Code. PowerShell is selected over Command Prompt, the full command line starts the Claude executable with its settings file, model, working directory and permission flag, a note says the prompt is read from stdin, and below it are the Executable, Working directory, Arguments, Environment keys and Native permission arguments rows](/screenshots/dry-run-command-2560x1008.png)

On Windows, the **Command** tab can show the command for **PowerShell** or
**Command Prompt**; pick one before you copy it. On macOS and Linux it shows
the POSIX shell form.

Secret values never appear: granted secrets are listed by name, and the
**Command** tab lists environment variable names without their values.

## Workflow steps

A [workflow step](/workflows/sub-workflow-steps) that runs a workflow file is
one entry, **Runs** and the file's path as written, with the workflow icon in
place of a harness icon. The child workflow picks its own harness, model and
settings when it starts, so the entry has no tabs, payload or command, and the
Dry Run doesn't list the child's steps. Its timeline entry is the same line.

A full inline workflow appears as a collapsed **Runs Inline workflow** entry with its step count. Expand it to inspect its steps; nested inline workflows expand in the same way. The CLI shows the same nested steps indented.

A workflow step with a single-step
[inline definition](/workflows/sub-workflow-steps#inline-definitions) is shown
as the prompt or script step it holds, with the usual tabs, as its child run
will start it: with this workflow's harness, model and other settings unless
the step sets its own, and with its <code v-pre>{{variables}}</code>
substituted from this workflow's variables. Its header carries a **Workflow**
badge, and its **Summary** adds a **Child run** section with the child's name.
References such as `$previous` in an inline prompt address the child run, so
the Dry Run never fills them with this workflow's output. When the definition
has its own managed or named `worktree`, the header shows a worktree badge
and the **Child run** section adds a note that the step runs in its own
worktree, with the worktree's mode, branch, base, setup command and working
directory; the **Command** tab uses that worktree too. Without one, the step
runs in this workflow's checkout.

While an inline workflow is open for [editing](/workflows/sub-workflow-steps#editing-an-inline-workflow),
**Dry Run Step** previews a step inside it, with the settings and variables that
step inherits from the workflow above. The whole-workflow Dry Run is not
offered there: right-clicking the workflow name acts on the workflow the inline
workflow belongs to.
The preview has no **Run workflow** button, and in the VS Code panel it has no
**Export** button. Its Summary also has a **Test run checkout** section saying
where a [Test run](/workflows/sub-workflow-steps#editing-an-inline-workflow) of
that inline workflow would execute: a fresh worktree that is never merged, the
workspace checkout (which the Test run asks you to confirm), or a base that does
not resolve. The Dry Run creates none of these.

## The footer

| Button           | What it does                                                                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copy command** | Copies the selected step's command, in the shell you picked. The command may name prompt files that ctrlyoke only writes when the step runs. |
| **Copy payload** | Copies the selected step's payload as plain text, so you can paste it into a tool ctrlyoke doesn't support.                                  |
| **Export**       | Exports the whole preview as JSON. VS Code opens it in an editor tab; the browser dashboard downloads it.                                    |
| **Run workflow** | Closes the Dry Run and runs the workflow.                                                                                                    |

**Copy command** and **Copy payload** need a step to be selected, so they are
unavailable on the Overview.

## From the CLI

`ctrlyoke run <file> --dry-run` prints the same preview, with secrets redacted,
without starting a harness. With `--json` it prints the preview as JSON and
exits `1` if the preview has an error diagnostic or an `unfinishedSteps` entry
(an enabled empty step), whether the workflow is a draft, a run or a file you
wrote by hand. See
[`ctrlyoke run`](/cli/ctrlyoke).

To see what a stopped or failed run would do before you resume it, use
`ctrlyoke continue --dry-run` or `ctrlyoke append --dry-run`. They list the
steps that will run and why, and report problems that would stop the command.
See [Preview what `continue` will do](/cli/ctrlyoke#preview-what-continue-will-do).

## Related

- [The dashboard](/guide/dashboard)
- [The output pane](/guide/output)
- [Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes)
- [Compatibility matrix](/harnesses/compatibility)
- [End conditions](/workflows/end-conditions)
