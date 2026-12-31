# Worktrees

A workflow can run in a separate [Git worktree](https://git-scm.com/docs/git-worktree)
instead of your working checkout. The harness then edits files on a branch of its
own while you keep working, and two workflows can run on the same repository
without touching each other's files.

```yaml
worktree:
  mode: managed
  base: main
  setup: npm ci
  merge: true
steps:
  - prompt: Add input validation to @src/api/users.ts and cover it with tests.
  - type: script
    script: npm test
```

`worktree` is a workflow-level field; steps cannot set their own. It can also
name a [worktree preset](#worktree-presets) with `{ use: name }`. In the
dashboard it is the **Worktree** picker on the Harness tab of the
[workflow properties panel](/workflows/properties-panel#worktrees).

## Choosing a mode

| Value                                   | Dashboard | What happens                                                                                     |
| --------------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `false`                                 | None      | The workflow runs in your working checkout and shares it with your own edits.                    |
| `true` or `{ mode: managed, … }`        | Managed   | A throw-away worktree and branch for each run. The branch is kept for review afterwards.         |
| `"branch-name"` or `{ mode: named, … }` | Named     | A persistent worktree on a branch you own. ctrlyoke never commits, merges or removes it.         |
| `{ use: name }`                         | Preset    | The worktree the workflow's `worktreePresets` entry describes. See [presets](#worktree-presets). |

When a workflow omits `worktree`, the
[`defaults.worktree`](/reference/settings#defaults-worktree) setting applies. Its
default is `false`.

**Pick Managed** for one-off runs you will review and then merge or throw away.
**Pick Named** for a branch you keep coming back to, such as a feature you
develop over several runs or a workflow you append follow-up prompts to.

Worktrees need a workspace with exactly one Git repository, and every workspace
folder must be inside it. If a workflow sets `worktree` in a workspace that
doesn't qualify, the run fails before any step starts. A worktree that only
comes from `defaults.worktree` is skipped instead: the run uses the working
checkout and records a notice saying why.

## Managed worktrees

```yaml
worktree:
  mode: managed
  base: main # optional; defaults to the commit your checkout is on
  setup: npm ci # optional; runs once in the new worktree
  merge: true # optional; merge the result back into your checkout
  keep: false # optional; keep the directory after the run
steps:
  - prompt: Upgrade the date library and fix any breakages.
```

`worktree: true` is shorthand for `{ mode: managed }`.

Each run gets a new branch named `ctrlyoke/<workflow-name>/<run>` and a new
worktree directory checked out from `base`. When the run completes:

1. ctrlyoke commits everything the run changed on that branch with the message
   `chore(ctrlyoke): auto-commit changes for "<workflow name>"`. The commit runs
   your repository's commit hooks, and ctrlyoke waits for them however long
   they take.
2. If the run changed nothing and the directory isn't kept, the branch is
   deleted.
3. With `merge: true`, the branch is merged into your working checkout (see
   [Merging back](#merging-back)).
4. Unless `keep: true` is set, the worktree directory is removed. The branch
   stays, so you can review, merge or delete it yourself.

If you stop or cancel a run before it completes, including when VS Code closes,
ctrlyoke still commits its changes to the run's branch but does not merge them.
The branch stays available, and **Continue** picks the run back up from that
branch; its work is merged only after the run completes.

### Merging back {#merging-back}

`merge: true` tries a fast-forward first and falls back to a merge commit. It
only touches your working checkout when it is safe to:

- the checkout must still be on the branch it was on when the run started;
- it must have no uncommitted changes;
- no other Git operation (merge, rebase, cherry-pick) can be in progress.

If any of these fails, the merge is skipped and the run reports why. If the
merge conflicts, ctrlyoke aborts it, leaves your checkout as it was and lists
the conflicting files. In every case the branch is still there to merge by hand.

### Keeping the directory

Removing the worktree directory also ends
[file-change undo](/guide/file-changes) for that run. Set
`keep: true` (**Keep directory** in the dashboard) when you want to inspect the
files in place, undo individual changes afterwards, or append follow-up prompts
to the run.

Appending to a managed run whose directory was removed recreates the directory
from the branch. Ignored files such as `node_modules` are gone, so `setup` runs
again; with a slow setup, `keep: true` saves that cost on every append.

### What blocks landing

ctrlyoke refuses to commit a managed worktree when it contains ctrlyoke runtime
files that Git would pick up. That covers untracked runtime output, and always
covers `.ctrlyoke/certs/`, `notifications/`, `temp/` and `logs/` even if you
track them, because they can contain secrets or short-lived data. The run then
reports the paths and keeps the worktree so you can clean it up. Runtime files
you track on purpose, such as saved prompts and attachments, land normally.

## Named worktrees

```yaml
worktree: feature/search-filters
steps:
  - prompt: Add a date-range filter to the search page.
```

The string form is shorthand for `{ mode: named, branch: feature/search-filters }`.
The object form adds `base` and `setup`:

```yaml
worktree:
  mode: named
  branch: "{{branch}}" # supplied with --var branch=feature/search-filters
  base: main # used only when the branch doesn't exist yet
  setup: npm ci # runs at the start of every run
steps:
  - prompt: Add a date-range filter to the search page.
```

ctrlyoke looks for an existing worktree of that branch and uses it. If there
isn't one, it creates the worktree, and creates the branch from `base` (or from
your current commit) if needed. The branch must not be the one checked out in
your working checkout.

ctrlyoke never commits, merges or removes a named worktree. What the harness
changes stays as uncommitted work in that worktree, and the next run on the same
branch picks up where the last one left off. Commit and merge it when you are
ready, or use **Sync** in the [Worktrees settings tab](#managing-worktrees).
While the run's harness terminal stays open, the worktree stays reserved; see
[Worktrees held by an open terminal](#held-by-open-terminal).

### Long-lived directories {#long-lived-directories}

By default a named worktree's directory comes from its branch. Set
`directory` to keep one long-lived worktree directory and check different
branches into it over time. This is useful when keeping a directory's
dependencies and build caches matters more than having a separate directory
for every branch:

```yaml
worktree:
  mode: named
  directory: bug-fix # a directory name, or an absolute/~-prefixed path
  branch: fix-race-condition # branch for this run
  base: origin/main # used only if the branch does not exist yet
  setup: npm ci # runs at the start of every run
steps:
  - prompt: Fix the race condition and add a regression test.
```

`directory` is optional on the named object. A bare name (no slash or
backslash) reuses the registered linked worktree whose directory is named
exactly `bug-fix`, wherever it is, or the directory ctrlyoke already derived
for a branch named `bug-fix` (`bug-fix-<hash>`), so a worktree you created by
hand or an older one can be reused without moving it. If more than one
matches, give its path. With no match, ctrlyoke creates the worktree at
`<worktree root>/bug-fix`, with no hash suffix. So `directory: research` with
`branch: research` creates a `research` branch in a `research` directory you
can keep. If you set [`worktrees.root`](#where-worktrees-and-history-live),
every repository shares it, so a new bare-name directory goes in a folder for
its repository instead, `<worktrees.root>/<repository>-<hash>/bug-fix`, and two
repositories can both use `directory: bug-fix`. An absolute or `~`-prefixed path selects a
registered worktree, or a new location that ctrlyoke creates. A relative path
containing separators is rejected. An existing folder that is not a linked
worktree of this repository is never adopted.
The selected path cannot be inside the source checkout or another worktree, and cannot contain either.

When the requested branch differs from the branch the directory holds,
ctrlyoke switches only if the directory is clean and no Git operation is in
progress. The previous run's changes stay in the directory, so commit them
before switching to another branch. If the directory is dirty, ctrlyoke
refuses and tells you to commit or stash the changes; ctrlyoke never stashes
or discards them. After committing (and pushing, if needed), run again. To
keep work on several branches uncommitted, use a separate directory for each
branch.

`setup` runs at the start of every run, whichever branch the directory holds.
A continued run uses the branch recorded by that run,
even if the workflow's current defaults have changed. ctrlyoke leaves the
directory on the selected branch when the run ends; it never switches back or
pushes. Commit and push the branch yourself when it is ready for review.

To see which worktrees a continued run will reuse, recreate, or create, run
[`ctrlyoke continue --dry-run`](/cli/ctrlyoke#preview-what-continue-will-do)
first.

## Worktree presets {#worktree-presets}

In Workflow Properties, workflow-defined rows with no references show **Unused**.
Unchecking a referenced preset asks for confirmation. If you remove it, choose
it again in the worktree picker to copy it back from the library or built-ins.

Worktree presets default to available for MCP agents. Set `mcp: false` to
hide a preset from agents; authored references still resolve normally. Library
copies retain this setting.

A workflow can declare named worktrees in `worktreePresets` and refer to them
by name. A preset is the managed or the named object form, always with its
`mode`; the `true` and bare-branch-string shorthands are not accepted. Names
start with a letter and use letters, digits, `_` and `-`.

```yaml
worktreePresets:
  lane:
    mode: managed
    merge: true
    setup: npm ci
  docs:
    mode: named
    branch: agent/docs
worktree:
  use: lane
steps:
  - prompt: Add input validation to @src/api/users.ts and cover it with tests.
```

Presets serve two readers:

- **You**, with `worktree: { use: "<name>" }`, which means "use this preset's
  worktree". The reference has no override fields; to change `base` or `setup`
  for one use, write the worktree out instead.
- **Orchestrator agents**, which queue a step into a preset's worktree with
  `append_step` (see [Agent-queued lanes](/workflows/sub-workflow-steps#agent-queued-lanes)).
  An agent can name a preset but never supply or change its fields, including
  `setup`.

### Picking a preset in the dashboard

In **Workflow Properties > Worktree**, the mode selector lists the workflow's
presets before **Managed** and **Named**, followed by your library's and the
built-ins' that the workflow doesn't define, marked **From your library** or
**Built-in**. A name the workflow already defines is its own. Choosing a
preset writes `worktree: { use: "<name>" }`, and picking a library or built-in
one also copies it into the workflow's `worktreePresets` in the same change
(keeping its `mcp` setting), so the file stays self-contained. The selector shows a read-only summary of the preset: its
mode, branch, base, setup command, and whether it merges or is kept. The
reference has no fields to edit; **Customize** copies the preset into the
Managed or Named form, where you can change it for this workflow only.

Inside an inline sub-workflow, the selector lists the presets of the workflow
that contains it first (because the parent creates the child's worktree),
followed by your library's and the built-ins' that the containing workflow
doesn't define; picking a library or built-in preset copies it into the
containing workflow's `worktreePresets` in the same change. A name the
catalog doesn't define stays in the selector with a warning. Saving a
sub-workflow step whose inline definition refers to a library or built-in
worktree preset copies the preset into the containing workflow's
`worktreePresets` with the step. A sub-workflow step that names a file shows
only that file's own presets; saving never writes the other file.

### Editing a workflow's presets in the dashboard {#editing-presets}

In **Workflow Properties > Definitions**, expand **Worktree presets** (the
**Manage presets** link under Harness → **Worktree** opens it). The count in its header is the number of presets the
workflow declares. Each row shows the preset's name, a **Managed** or **Named**
chip, **Merges** for a merging preset, the branch for a named one, how many
references use it, and its setup command. Expand a row to edit the preset as a
Managed or Named worktree; **Add preset** creates one, and a preset's name can
be changed while nothing references it. Presets that agents may queue lanes
into live only here, so an empty section says so.

A named preset's row carries the note from [Named presets](#named-presets), and
warns when its branch is the workflow's own named `worktree` branch (the run
holds that worktree, so every lane would fail) or when another preset in the
same catalog uses the same branch.

**Edit preset** on a selected reference opens its row here. Changes apply to
everything that uses the preset; deleting a preset leaves existing references
with a warning. While the workflow has no presets and the library offers none,
the Worktree dropdown shows a disabled **No presets** entry where they would be
listed.

An inline sub-workflow edits its own presets in this section while you are
inside it, whether it is written as a queue (`steps`) or as a single step. Inside an inline sub-workflow the
selector offers the presets of the containing workflow, so **Edit preset**
isn't offered there: go back to the containing workflow to change them.

### Where a reference can go

`worktree: { use }` is accepted on:

- the workflow root, including a single-step prompt file, which can declare its
  own `worktreePresets`;
- the root of an inline [sub-workflow](/workflows/sub-workflow-steps#inline-definitions).

It is not accepted on a root workflow or script step file: those files cannot
declare `worktreePresets`, so a reference there could never resolve. Steps
never take a `worktree` of their own.

### Where a reference resolves {#preset-resolution}

A reference stays a reference in the file. It is resolved where the worktree is
prepared: when the run starts for the workflow root, and when the child
launches for a sub-workflow step. The dry run resolves it the same way.

Which catalog it resolves against depends on where it is written:

| Written on                              | Resolves against                                           |
| --------------------------------------- | ---------------------------------------------------------- |
| A top-level workflow's root             | That workflow's own `worktreePresets`                      |
| An inline definition's root             | The `worktreePresets` of the workflow that **contains** it |
| The root of a file a workflow step runs | That file's own `worktreePresets`                          |

There is no fallback to settings or built-in presets at run time, so a file
means the same thing on every machine.

An inline child's reference uses its container's catalog because the parent
creates the child's worktree before the child exists: the entry describes "a
worktree I hand to a child". The inline definition's own `worktreePresets`
exist for the lanes its own agents queue. The child's run file holds the
resolved copy, since the child cannot see its parent's catalog.

```yaml
worktreePresets:
  review:
    mode: managed
steps:
  - type: workflow
    name: implement
    workflow:
      worktree:
        use: review # resolved from this file's worktreePresets
      steps:
        - prompt: Implement the plan.
```

### When a reference names a missing preset {#dangling-references}

- Loading the file warns that the preset isn't defined.
- The dry run reports a blocker, because the run, or that sub-workflow step,
  really would fail.
- Starting the run fails before any step runs, in the same phase as a worktree
  that can't be created. A sub-workflow step with the bad reference fails when
  it launches, under its `onFail`.

A missing preset never falls back to your working checkout.

**Extract to file…** and **Inline a copy** keep references from dangling. When
extracting an inline workflow whose `worktree` is `{ use: "<name>" }`, the
preset is written into the new file's `worktreePresets` and the reference is
kept; if that file already holds a different preset of the same name, the
resolved config is written in its place. Inlining a copy of a file writes the
resolved config into the inline definition's `worktree`.

### Built-in presets {#built-in-worktree-presets}

Two presets are built in:

| Name         | Is                               | Meaning                                   |
| ------------ | -------------------------------- | ----------------------------------------- |
| `isolated`   | `{ mode: managed }`              | A fresh branch, left for you to review.   |
| `merge-back` | `{ mode: managed, merge: true }` | A fresh branch, merged back when it ends. |

Neither has a `setup` command, because a built-in can't know your project's
install command. The names are reserved. A built-in reaches a workflow only by
being copied in, so the workflow holds an editable copy. A template does that
with `_templateMeta.worktreePresets`:

```yaml
_templateMeta:
  worktreePresets: [isolated]
steps:
  - prompt: Try the refactor on a branch of its own.
```

A preset of the same name that the template writes itself wins over the
built-in. An unknown name fails when the template is used to create a workflow.

### Named presets {#named-presets}

A named preset targets one persistent worktree, so lanes from it share it:

- **One at a time.** Two members of one parallel group can't use one named
  preset, and a lane fails when it starts while another run holds that
  worktree, such as another workflow's lane or your own run on that branch.
  The worktree's branch also can't be the workflow's own named `worktree`
  branch, since the run holds it.
- **Shared state.** Each lane starts in the worktree the last one left, with
  its commits and any uncommitted changes. A dirty directory isn't switched to
  another branch, so have each lane commit.
- **No merge.** ctrlyoke never merges, commits to or removes a named worktree.
  Its lanes have no merge result.

Use a managed preset for parallel lanes. A named preset suits sequential lanes
that keep feeding one long-lived branch, such as a docs branch or a spike you
review and merge yourself.

### Preset library and defaults {#preset-library-and-defaults}

In **Settings > Workflow > Definitions**, the **Worktree presets** card
edits the user or workspace library (`worktreePresets`). The built-in
`isolated` and `merge-back` presets are read-only; duplicate one to change it.
A library preset you write in `settings.json` under a built-in's name replaces
that built-in. Check a preset to copy it into new
workflows (`defaults.worktreePresets`). A workflow that writes its own
`worktreePresets` map, even an empty one, gets no defaults, and existing
workflows keep their own copies.

In Workflow Properties > **Definitions**, the **Worktree presets** section lists the built-in and
library presets beside the workflow's own. Check one to copy it into the
workflow and uncheck it to remove it. A workflow-only preset has no checkbox:
remove it with its delete button, or use **Save to library** to add it to the
user or workspace library. Every row has a copy button that makes a
workflow-only duplicate under a new name. Use **Reset**
on a copy marked **Differs from built-in** or **library** to restore the
original. **Open library** jumps to
the settings card, and **Reset all to defaults** reseeds the presets from your
defaults while keeping any preset a reference still uses.

Checking a named preset adds it to each new workflow you create. Every workflow
that uses it then shares one worktree, and only one of them can run there at a
time.

The worktree default can also select a built-in or library preset
(`defaults.worktree: { use: "merge-back" }`). It is resolved when a run
starts and is not copied into the workflow's `worktreePresets`. A name that no
preset defines fails the run before any step, and Dry Run reports it as a
blocker; the run never falls back to your working checkout. In Workflow
Properties, **Set as Default** on a worktree preset is offered only when the
library or the built-ins hold an identical preset of that name.

## Setup commands

`setup` runs in the worktree's root before the first step. Use it to install
dependencies or generate files that are ignored by Git and so missing from a
fresh checkout:

```yaml
worktree:
  mode: managed
  setup: npm ci && npm run build
vars:
  env: staging
steps:
  - prompt: Run the {{env}} smoke tests and fix what fails.
```

- Setup output streams into the output pane as the run starts and is saved with
  the run's history.
- <code v-pre>{{name}}</code> [variables](/workflows/variables) are substituted
  into the command.
- The `execution.scriptTimeoutSec` setting limits how long it may run.
- A managed worktree runs setup once, right after ctrlyoke creates it, and
  again whenever its directory is recreated.
- A named worktree runs setup at the start of every run, so a dependency
  change pulled or merged into the branch since the last run is installed
  before the first step. Resuming or continuing a run whose setup already
  succeeded does not run it again. Omit `setup` if you don't want it to run.

### When setup fails

A failed setup stops the run before any step starts and marks it as failed.
Setup is not covered by [`errorBehavior`](/workflows/error-handling), because no
step is running yet; retrying or continuing past a worktree that was never set
up would only fail later.

There is no separate retry action. Fix the cause (or the `setup` command) and
press **Run** again: ctrlyoke reuses the same worktree and runs setup again. The
failed attempt's output stays in that run's history. Until setup succeeds,
every workflow that uses that `directory` needs a `setup` command: a run without
one is refused, because the worktree was never provisioned.

## Parallel groups

All members of a [parallel group](/workflows/parallel-steps) run in the
workflow's one worktree, side by side. ctrlyoke does not give each member its
own worktree or merge their work, so give each member independent files to
change.

## Files from your working checkout

Some files a prompt references live only in your working checkout because Git
ignores them: pasted images and dropped file copies in `.ctrlyoke/attachments/`,
saved prompts in `.ctrlyoke/prompts/`, ctrlyoke's own logs, and similar. A
worktree run can still use them:

- A whole-file `@` reference, such as a pasted image, is copied into the
  worktree at the same relative path, so the harness can open it.
- A `#selection:` or `#sym:` excerpt, or a step whose prompt is a file, is read
  from your working checkout.
- A directory reference (`@.ctrlyoke/attachments/`) is not allowed.

The output pane notes each file read or copied this way. This applies only to
ignored files. A tracked or untracked-but-not-ignored file that is missing from
the worktree is a real difference between branches, so it is not imported.

## Where worktrees and history live

Worktree directories go next to your repository, in `<repository>.worktrees/`.
If that folder can't be created, ctrlyoke uses `~/.ctrlyoke/worktrees/` instead.
To put them somewhere else, set
[`worktrees.root`](/reference/settings#worktrees-root) to an absolute or
`~`-prefixed path. It is a user-only setting.

A worktree run's history belongs to the checkout that started it, so it shows in
that VS Code window's dashboard like any other run. If you open a worktree
directory as its own VS Code workspace, that window keeps a separate history.

## Managing worktrees {#managing-worktrees}

The **Worktrees** tab in the dashboard's [settings](/guide/settings) shows the
effective worktree root and, under **Manage Worktrees**, every linked worktree
of the repository with its owner (ctrlyoke-owned for managed worktrees,
user-owned for named ones), branch, and whether a run is using it. The command
**ctrlyoke: Manage Worktrees** opens the dashboard.

![The Worktrees tab: the effective root, the main checkout, and a kept ctrlyoke-owned managed worktree with Delete branch…, Remove and Force remove](/screenshots/worktrees-tab-1344x1408.png)

Each row starts with a [posh-git](https://github.com/dahlbyk/posh-git) style
status line, such as `[feature/x ↑18 +1 ~0 -0 | +0 ~3 -0 !]`:

| Part               | Means                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `↑n` / `↓n` / `≡`  | For local branches, commits ahead of/behind your checkout's branch; for PR branches, commits ahead of/behind the configured upstream. `×` means that upstream is gone. |
| `+a ~m -d`         | Added, modified and deleted files. Staged changes come first; after a `\|`, changes not yet staged.                                                                    |
| `!n`               | Files with unresolved merge conflicts.                                                                                                                                 |
| Trailing `!` / `~` | The worktree has unstaged changes / only staged changes.                                                                                                               |

Next to it, the row says whether a local branch is **Ready to merge** (no
uncommitted changes and commits to bring in), has **Uncommitted changes** or
**Merge conflicts**, or is **Up to date** or **Behind** your branch. PR branches
show **Unpushed commits**, **Pushed**, **Behind &lt;upstream&gt;**, or
**Upstream gone**. Hover the status line for the comparison target in words.
The counts refresh when the tab opens and when you select **Refresh**.

Actions on a row depend on the worktree:

| Action                         | Does                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Sync with &lt;branch&gt;**   | For a named worktree: merges its branch into your checkout's branch, then merges that branch back into it.               |
| **Update from &lt;branch&gt;** | For a PR branch: merges your checkout's branch into the PR branch without merging the PR branch back into your checkout. |
| **Delete merged branch**       | Deletes a ctrlyoke branch that is provably merged into the branch it was created from.                                   |
| **Delete branch…**             | Deletes a ctrlyoke branch that isn't provably merged, after confirmation.                                                |
| **Remove** / **Force remove**  | Removes a managed worktree's directory. Force remove also discards uncommitted changes in it.                            |
| **Repair entry**               | Fixes a stale Git worktree entry.                                                                                        |

Above and below the list:

- **Sync All with &lt;branch&gt;** syncs every eligible local named worktree in turn. PR branches are excluded because Sync would merge unreviewed PR work into your checkout. A branch
  that can't merge cleanly is skipped and reported; the rest still run.
- **Clean up safe merged branches** deletes the selected ctrlyoke branches.
  Only inactive branches proven merged are preselected; squash and rebase
  merges stay a manual choice.
- **Prune stale Git entries** clears worktree entries whose directory is gone.

A worktree in use by a run can't be removed or synced. Its row names the run, and in VS
Code **Open owning workspace** opens the window that owns it.

### Worktrees held by an open terminal {#held-by-open-terminal}

A named worktree stays reserved after its workflow finishes for as long as the
harness terminal is open, which it is by default
([Reuse running terminal](/guide/terminal#what-happens-when-a-step-ends)), so
that follow-up prompts can still run in it. Sync and other runs wait for that
reservation, because the open harness can still change files in the worktree:
you can type to it, and its background tasks can still be running. Merging
underneath it could mix its edits into the merge.

When an open terminal is the only thing holding a worktree, the row says
**Held by open terminal** and offers **Exit terminal**. **Exit holding
terminals** at the top of the list exits all of them, so that **Sync All**
includes those worktrees. Exiting sends the harness Ctrl+C so it quits, then
ends the process. The session isn't lost: a later step or run can resume it.

To exit terminals from the workflow list, right-click a workflow and choose
**Exit Terminal**, or **Exit All Idle Terminals** for every workflow that isn't
running or paused. Turn on `execution.closeTerminalOnComplete` if you would
rather terminals always close when a workflow finishes.

## See also

- [`worktree`](/reference/workflow-schema#workflow-file-worktree) in the workflow
  schema reference
- [Agent-queued lanes](/workflows/sub-workflow-steps#agent-queued-lanes)
- [Workflow properties panel](/workflows/properties-panel#worktrees)
- [Parallel steps](/workflows/parallel-steps)
- [Error handling](/workflows/error-handling)
