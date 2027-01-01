# Sub-workflow steps

A sub-workflow step runs another workflow as a child run and waits for it to
finish. The workflow is either a file or an [inline definition](#inline-definitions)
written inside the step. The child has its own workflow settings and its own
output, kept inside the parent run, while the parent continues with the next step
after the child completes.

A child run is stored inside the parent run that started it. It has no workflow
of its own and no row in the workflow dropdown, so you reach it from its step.
When you run the parent again (Run, Re-run or Continue), the step's child run is
recorded in that parent run, whether the step runs a file or an inline definition.
A step that runs more than once in the same parent run, such as after **Continue
from step**, keeps each of its child runs as a numbered attempt; the parent step
records which attempt it is showing. Each member of a parallel group, and each
pass of the final step, has its own child runs. If an earlier child run of the
step is still running or paused, the new child cannot start, and the step fails
under its `onFail` without touching that run.

A child run goes wherever its parent run goes. Moving a run to Recently deleted,
deleting its workflow, Clear all history, pruning under `runs.maxRuns`, and
exporting the run all include its child runs, at every depth. Restoring the run
brings them back. A run with a child that is running or paused cannot be moved to
Recently deleted or pruned, so the count can briefly exceed `runs.maxRuns`. To
remove one attempt without touching the rest of the run, use **Delete** in the
step's **Runs** list; see [Deleting a child run](#deleting-a-child-run). A step's
**View run →** that leads to a child run which has since been deleted shows a
short notice and returns you to the step's current attempt, or to its definition.

```yaml
steps:
  - name: implement
    prompt: Implement the change and run the focused tests.

  - type: workflow
    name: verify
    workflow: workflows/verify.ctrlyoke.yaml
    enabled: true
    color: "#6b8e23"
    onFail: continue

  - name: summarize
    prompt: |
      Summarize the verification output:
      $previous:summary
```

## Fields

| Field      | Purpose                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `type`     | Set to `workflow`.                                                                                           |
| `workflow` | Path to the workflow file to run, or an [inline definition](#inline-definitions).                            |
| `name`     | Optional label shown for this step.                                                                          |
| `enabled`  | Set to `false` to skip this step; defaults to enabled.                                                       |
| `color`    | Optional step color.                                                                                         |
| `onFail`   | `stopWorkflow` (default) stops the parent when the child fails; `continue` records the failure and advances. |

## Inline definitions

Use an inline definition when the child needs its own run or worktree but does
not need a separate workflow file. An inline definition is a full workflow: several
steps, `parallel` groups, a `finalStep`, and the workflow-level properties of a
workflow file (`vars`, `maxSteps`, `worktree`, `conditions`, `worktreePresets` and
so on). It can contain further workflow steps, inline or file, nested to any
depth. The child inherits the parent's
workflow-level settings as an ordinary step of the parent would: harness,
model, execution mode, agent, skills, MCP servers, hooks, secrets, additional
arguments, tool permissions, sandbox and sandbox mode, prior-context detail,
error behavior, and the workflow-level pre- and end conditions. It also gets
the parent's effective variables, including host-provided `--var` values,
substituted once in the child. Values on the inline definition and its steps take
precedence, and host `--var` values still beat every authored default.
A parent root `endCondition` or `preCondition` written as a preset reference
(`{ use: committed }`) uses the parent's preset in the child: the reference is
resolved against the parent's `conditions`, not the inline definition's, so the
child gets the parent's check even when it declares no presets.
A root `worktree: { use: name }` follows the same rule: the parent creates the
child's worktree before the child exists, so the name is looked up in the
`worktreePresets` of the workflow that contains the inline definition, not in
the definition's own. A child run file holds the resolved copy. A child that
runs a workflow _file_ resolves its reference against that file's own presets.
An undefined name fails the step when it launches. See
[worktree presets](/workflows/worktrees#preset-resolution).

What the child inherits is the parent's _authored_ workflow settings: the ones
written in the parent's file or inline definition, not the ones ctrlyoke filled in
from your settings when the parent started. The child fills what is still unset
from the global settings the run started with, whether the child starts first
or last. Changing a global setting after the run started does not reach it, as
it does not reach the parent. A partly written `toolPermissions` keeps its
authored fields and takes the rest from settings. The Dry Run preview, the
inherited values in the inline editor and **Test run** show the same values.
A child that has already started follows later changes to its own and its
ancestors' settings; see
[Editing a running sub-workflow's settings](#editing-running-settings). A run started by
ctrlyoke 0.10.0 or earlier did not record which settings it filled in, so an
inline step added to that run inherits those filled-in values.

Without its own `worktree`, the child runs where the parent runs, including
the parent's worktree. Relative file references in the inline step resolve
from the parent workflow file's folder, and external roots approved for the
parent workflow file apply to the child.

```yaml
vars:
  target: src/core
steps:
  - type: workflow
    name: check core
    workflow:
      type: script
      script: "npm test -- --grep '{{target}}'"
      worktree:
        mode: managed
```

```yaml
steps:
  - prompt: Plan the change.
  - type: workflow
    name: implement
    workflow:
      worktree:
        mode: managed
      steps:
        - name: code
          prompt: Implement this plan: $parent:previous
        - name: test
          prompt: Run the tests and fix failures.
          resumeSession: true
          sessionId: 1
      finalStep:
        prompt: Review the result.
```

An inline definition can also be a single prompt, script or workflow step, as in
the first example; that shorthand takes the workflow-only keys `worktree`, `vars`,
`maxSteps`, `usageGuard`, `conditions`, `worktreePresets` and `stepPresets`.
Two things stay with the enclosing file: `trustedExternalRoots`
(an inline definition always uses the parent's effective set) and file metadata
(`$schema`, `schemaVersion`, `_templateMeta`) and run bookkeeping, which are
rejected. The child is materialized at launch and its run file is self-contained.

An inline child starts a new session, so the parent's `sessionId`,
`resumeSession`, and relative `priorContext` selectors are not inherited; a
run-address `priorContext` (`{ workflow, run }`) is. Inside the definition,
step numbers, `sessionId`, `priorContext`, `$previous`, `$step:N`, `$all` and
`$finalStep` address the definition's own steps, counted from 1 in queue order,
as in a workflow file. A reference that points at nothing, such as `$previous`
in its first step, is a validation error. A single-step shorthand has no earlier
steps, so every such reference in it is an error. To read the parent's output
instead, use `$parent:` references; see
[Reading the parent's output](#reading-parent-output). A parent's own `$step:N`
that names the workflow step receives the child's full output.

The child workflow is named after the step's `name`, or else after the parent
and its position, such as `Release · step 3` or `Release · final step pass 2`.

Sub-workflow steps can appear in `steps` or `finalStep`. A file can also consist
of a single workflow step at its root:

```yaml
type: workflow
workflow: workflows/next.ctrlyoke.yaml
```

The root-level form starts a one-step workflow that can be extended with later
steps. Workflow steps can also be members of a `parallel` group; see
[Parallel sub-workflow steps](#parallel-sub-workflow-steps).

## Which workflow settings apply

A file-referenced child is its own workflow. It uses its own harness, variables,
and `finalStep`; these are not inherited from the parent. Host-level `--var`
overrides still apply to the child: `ctrlyoke run --var name=x` replaces the
default of `name` in every file the run launches, at any depth, as it does in
the top-level workflow, and a name the child does not declare is added to its
variables. An [inline definition](#inline-definitions) sees the same values
through the parent's effective variables. VS Code has no host-level `--var`.
The `workflow` path is resolved like a
prompt file reference and is not variable-substituted. A relative path is
resolved using the same workflow and workspace locations as a prompt file path.

### The recorded copy of a workflow file {#file-child-copy}

The first time a parent run starts a step that runs a workflow file, ctrlyoke
reads and validates the file once and records a copy of it on that step in the
parent run (a parallel group reads every member's file before any member
starts). The child launches from that copy, and so does every later attempt of
the step, every `finalStep` pass and a rewind in the same run. Within a run the
file is not read again, so an edit to the file while the run is going does not
reach it. The copy lives only in the run: saving the parent, **Extract to
file…** and starting a new run leave it behind, so Re-run and **New Run (Don't
Start)** read the file again. Relative paths inside the child (scripts, `@` references and
nested `workflow:` paths) still resolve from the file's own folder. Follow-ups
you add to the child change this run's copy and never write the file; see
[Following up a child](#following-up-a-child).

## Execution directory and worktrees

The child's own `worktree` setting is honoured:

| Child workflow setting | Where it runs                                                                      | Branches from                    | `merge: true` merges into |
| ---------------------- | ---------------------------------------------------------------------------------- | -------------------------------- | ------------------------- |
| `worktree` omitted     | In the parent's execution root, including the parent's worktree when there is one. | —                                | —                         |
| `worktree: false`      | In the workspace's main checkout.                                                  | —                                | —                         |
| Managed worktree       | In a new managed worktree.                                                         | `base`, else the parent's `HEAD` | The parent's checkout     |
| Named worktree         | In the named worktree, created or reused.                                          | `base`, else the parent's `HEAD` | — (named never merges)    |

A worktree child treats the parent's checkout as its source checkout, as a
top-level run treats the workspace's: its branch starts from the parent's
current commit, its target branch is the parent's branch, and `merge: true`
merges into the parent's checkout. A child of a managed parent therefore
merges into the parent's worktree branch, and the parent's own settlement
carries that work on; a child of a parent in the main checkout merges into
main. The parent waiting on the child does not block that merge, but another
child still working in the same checkout does. The child's run history stays
with the parent's, under the checkout the run was started from. New worktrees
go in the main checkout's worktrees folder (`<main>.worktrees/`, or
`worktrees.root` when set), beside the parent's, never inside it.

The rule applies at every level, so a worktree child can fan out itself. With a
parent in the main checkout, a managed child with `merge: true` whose own
`parallel` group runs lanes with `merge: true` has each lane branch from the
child's worktree and merge into it. Once the child's steps finish, it merges
the combined work into the main checkout. All three worktrees sit side by side
in `<main>.worktrees/`.

Continuing the parent run, which resumes a stopped child, keeps the checkout
the child's worktree branched from: it reuses its worktree and base, its target
branch is still the parent's, and `merge: true` still merges into the parent's
checkout. If that checkout has since been removed, the continue fails and names
it rather than merging somewhere else.

Before a fresh child with a worktree starts, ctrlyoke checks the parent's
execution checkout. A clean checkout proceeds. Dirty changes in a ctrlyoke
managed worktree are checkpoint-committed with the same deterministic message
used when settling that worktree, so the child starts with those changes. If the
parent is in the main checkout or a named worktree, startup fails with the dirty
file count; commit or stash those changes first. `worktree` omitted or
`worktree: false` does not trigger this check. Reattaching to an existing child
also skips it because its worktree already exists.

## Parallel sub-workflow steps

A `parallel` group can hold workflow steps beside prompt and script steps. Each
workflow member is its own child run, so a member whose child sets `worktree`
works in its own checkout, index and branch, and its siblings never see its
edits. That makes a whole-tree command such as a test suite or `git add -A`
safe inside one lane:

```yaml
steps:
  - parallel:
      - type: workflow
        name: Lint rules
        workflow:
          prompt: Implement the lint rules described in the plan, run the tests, then commit.
          worktree:
            mode: managed
      - type: workflow
        name: Palette
        workflow:
          prompt: Implement the command palette described in the plan, run the tests, then commit.
          worktree:
            mode: managed
    failFast: false
  - name: Integrate
    prompt: Merge the branches reported in $step:summary:1-2, run the tests, and commit.
```

Before the group starts, ctrlyoke resolves and checks every member's child once.
A missing or invalid child file, or a cycle, fails that member alone, and its
`onFail` decides whether the parent continues once the group finishes. Every
member's child file is read once, when the group starts (or when the member
joins a running group), and the run keeps that copy: a member that waits for a
free slot starts from it, so an edit made to the file in the meantime is picked
up only by a Re-run.

A member whose child sets `merge: true` merges into the parent's checkout, so
it cannot share a group with a member that works in that checkout: a prompt or
script member, a workflow member whose child has no `worktree`, or, when the
parent runs in the main checkout, one whose child sets `worktree: false`. The
merge would land while that member is still editing. The group fails before
any member starts and names both members. This applies even when the group
runs one member at a time (`queue.maxParallelSteps: 1`). Give the editing
member its own worktree, or drop `merge` and leave the merge to a step after
the group.
Members whose children all have their own worktrees, with or without
`merge`, can share a group.

A member whose child sets a named worktree (`worktree: lane/docs` or
`{ mode: named, branch: lane/docs }`) works in that worktree, creating it from
its `base`, else the parent's `HEAD`, or reusing it when it already exists. A
named worktree never merges, and ctrlyoke never commits to it: the child's own
steps commit, and the branch stays for a later step to use. Only one run can
hold a named worktree at a time, so two members whose children name the same
branch cannot share a group. `refs/heads/lane/docs` and `lane/docs` are the
same branch. The group fails before any member starts and names both members;
give each member its own branch, or move one of them out of the group. A branch
built from a `{{variable}}` is only known once the child starts, so a clash
between those fails the later member at its start instead. A child that names
the named worktree its own parent runs in fails to start, under its `onFail`.

Members whose children have no `worktree` share the parent's checkout the way
prompt and script members do, including the parent's own worktree. Several of
them can run side by side in a managed or named parent's worktree, and they see
each other's edits there. A `merge: true` member still cannot join them, for
the reason above.

When the group runs members side by side, the parent's checkout is checked once
for the whole group, using the
[worktree rule](#execution-directory-and-worktrees) above, so every worktree
member branches from the same commit. If that check refuses a dirty checkout,
only the members whose child creates a worktree fail. When the group runs one
member at a time (`queue.maxParallelSteps: 1`), each worktree member is checked
when it starts instead, because an earlier member may have changed the checkout.

### Authored waves {#authored-waves}

A long change can be run as waves: a group of lanes that each work in their
own worktree, a step that merges their branches and fixes what breaks, then the
next group, which starts from that merged result. Each lane is a workflow file
of its own, with `worktree: { mode: managed }` and whatever steps it needs:

```yaml
name: editor-intelligence
worktree: false
steps:
  - parallel:
      - { type: workflow, workflow: waves/location.ctrlyoke.yaml }
      - { type: workflow, workflow: waves/lint-rules.ctrlyoke.yaml }
    failFast: false
  - name: Merge wave 1 and fix
    prompt: |
      Merge every branch reported in $step:summary:1-2 into the current branch,
      resolve conflicts, run the tests, fix failures, and commit the result.
  - parallel:
      - { type: workflow, workflow: waves/completions.ctrlyoke.yaml }
      - { type: workflow, workflow: waves/diagnostics.ctrlyoke.yaml }
    failFast: false
```

Both lanes of a wave branch from the same commit. A lane without `merge` keeps
its branch when it settles, and the step's output reports it, so
`$step:summary:1-2` gives the merge step every lane's branch at a bounded size.
`failFast: false` keeps one failing lane from cancelling the others' work.

The next wave branches from the parent's `HEAD` when it starts, so the merge
step must commit. If it leaves the main checkout dirty, every worktree member
of the next wave fails to start under its `onFail`, with the number of dirty
files, before any of them runs. In a managed parent the leftover changes are
checkpoint-committed instead, as described
[above](#execution-directory-and-worktrees).

A script merge step cannot read `$step:summary`. Give the lanes named
worktrees instead, so the script knows each branch in advance, or read each
lane's branch from the `subWorkflowSettled` events in the run's
`events.jsonl`, which sits beside the file named by `CTRLYOKE_WORKING_FILE`.
To have each lane merge as it settles instead, set `merge: true` in its file;
a conflict is then reported in its step output for the merge step to resolve.

`queue.maxParallelSteps` caps how many children run at once, and each child's
own parallel groups apply their own limit on top. With `failFast: true` (the
default), a failing member stops its running siblings' children. Those siblings
are cancelled, not stopped by you, so the group fails for the failing member's
reason, and that member's `onFail` decides what the parent does, as with prompt
members. Stopping the parent stops every member's child. In the CLI, children
that run beside each other run their steps headless, because only one of them
could use the terminal.

Stopping one member's child directly, from its own run, cancels only that
member. Its siblings keep running, and once they finish the parent stops rather
than moving on without that member's work. Continuing the parent keeps the
members that finished and reconnects the stopped member to its child run, which
re-runs the step its stop interrupted, then continues after the group.

A window reload or a crash while members run leaves the parent stopped inside
the group. Continuing it keeps the members that finished and reconnects each
member that was still running to its child run, in the worktree that child
already has, so no lane starts over in a second worktree. Each reconnected
child re-runs the step the reload interrupted.

Lanes that finish close together settle one at a time: each lane in turn
commits its work, merges it when its child sets `merge: true`, and removes
its worktree. A lane with `merge: true` waits up to two minutes for its
siblings' settlements and merges, then merges on top of them: a fast-forward
or a merge commit, or `conflict` with the conflicting files when both changed
the same lines. It is reported as `blocked` only if its siblings are still
settling after that wait, or if something other than a sibling's merge holds
the parent's checkout. Stopping the run while a lane waits ends the wait at
once: the lane's merge is reported as `blocked`, and its branch is kept with
its work on it. To resolve the lanes together in one place, drop
`merge` and leave the merge to a step after the group, as in the example.

### Agent-queued lanes {#agent-queued-lanes}

An agent can queue lanes too, through the built-in ctrlyoke MCP server's
`append_step`, but only from [worktree presets](/workflows/worktrees#worktree-presets)
the workflow author declares in the root `worktreePresets` map. A worktree's
`setup` is a script, and agents never supply scripts, so the author owns every
field of a preset; the agent only names one. A managed preset gives each lane a
fresh branch:

```yaml
worktreePresets:
  lane:
    mode: managed
    merge: true
    setup: npm ci
conditions:
  committed:
    usedAs: endCondition
    script: git status --porcelain
    compareSource: stdout
    operator: isEmpty
steps:
  - prompt: Split the plan into independent tasks and queue each one as a lane.
    mcpServers:
      - ctrlyoke
```

The agent adds `worktree: { "use": "lane" }` to a step, flat or as a parallel
group member, and ctrlyoke queues it as an inline workflow step whose child
runs in its own worktree, exactly like an authored lane. The preset is copied
into the step when it is queued, so editing the preset later does not change
lanes already queued. `workflow_status` lists the presets under
`metadata.worktreePresets`, with each one's `mode` and, for a named preset, its
`branch`; an empty list means the workflow declares none, and
then `append_step` refuses `worktree` altogether. See
[MCP tools](/reference/mcp-tools#append-step) for the request shape.

The built-in [Spec-Driven Loop](/workflows/templates) template declares a
`lane` preset like the one above, with its `laneSetup` template variable as
`setup`, and its orchestrator agent queues parallel work as lanes whenever the
workflow declares a preset. It follows each group of lanes with a sequential
step that merges any lane that did not merge cleanly and runs the tests on the
combined result.

A lane should carry an end condition that checks its work was committed, such
as the `committed` preset above. When the workflow declares condition presets,
`append_step` warns about each lane queued without one, flat or in a parallel
group. Plain parallel members are not warned about, because they share the
parent's checkout and a clean-tree check would fail on their siblings' edits.

While a lane is pending, the agent can change it with `edit_step`: edit its
prompt and other prompt-step fields, switch it to another preset, or clear
`worktree` to turn it back into an ordinary prompt step. Setting `worktree` on
a pending prompt step makes it a lane. Any pending workflow step with exactly a
lane's shape (an inline prompt step with a managed or named worktree and no
`onFail`)
counts as a lane, whoever wrote it; other workflow steps cannot be edited
through MCP. `workflow_status` lists a lane as a workflow step with
its child run, the child's live state and branch while it runs, and its merge
result once it settles.

A lane with `merge: true` follows the
[merge rule](#parallel-sub-workflow-steps) when it joins a running step
through `append_step`'s `parallelWithCurrent`: it is refused beside a running or
pending prompt or script step, or beside a workflow step whose child has no
worktree, because that member is editing the checkout the lane would merge
into. A lane without `merge`, or one joining a group of lanes, is admitted.
`edit_step` follows the same rule for a pending member of the running group:
switching it to a merging preset, wrapping it into a merging lane, or turning
it back into a prompt step beside a merging lane is refused the same way.

#### Named presets {#named-lanes}

A preset can also be the named form, for sequential lanes that keep feeding
one long-lived branch:

```yaml
worktreePresets:
  docs:
    mode: named
    branch: agent/docs
    setup: npm ci
```

Lanes from a named preset share that one worktree:

- They run one at a time. `append_step` refuses two lanes on one branch in a
  parallel group, a lane that joins the running group with
  `parallelWithCurrent` while a member holds the branch, and a lane on the
  attached run's own named branch. A lane also fails when it starts while
  another run holds the worktree, with a retryable error that names
  the run.
- Each lane starts where the last one left off, with its commits and any
  uncommitted changes, and a dirty directory is not switched to another
  branch. Give a named lane the `committed` end condition.
- ctrlyoke never merges the branch, so the lane has no merge result and an
  orchestrator's integration step leaves it alone.

Use a managed preset for parallel lanes.

## Appending a workflow file as a sub-workflow {#queuing-a-workflow-file-as-a-sub-workflow}

In VS Code, right-click a workflow file in the Explorer or on its editor tab,
or use the **Run with ctrlyoke** menu in the editor title bar, and choose
**Append as Sub-workflow with ctrlyoke**. Like **Append Steps with ctrlyoke**,
it appears once the active queue has at least one step.
This adds one workflow step that runs the file as a child run, instead of
copying the file's steps into the workflow the way **Append Steps with
ctrlyoke** does. The child keeps its own settings and `worktree`, and its run is recorded in the parent run.

The step goes onto the workflow the dashboard panel is showing:

- If that workflow is running, pausing or paused, the step is added to the end
  of its queue and runs after the steps already queued.
- If it is a run that has finished, stopped or failed, the step is added and
  nothing starts. Press **Continue** to run it.
- Otherwise it is added to the queue like any other step.

In the dashboard, the same action is in three places. Each one puts the step on
the workflow you are viewing:

- **New → Append as Sub-workflow…**, while a workflow is open. It opens a list
  of the project's workflows with the same search and filters as the workflow
  dropdown. Choosing one copies it into an inline workflow step; **Browse for a
  file…** adds a step that runs a file instead, picked through VS Code's file
  picker in the panel or a workspace file list in the browser dashboard.
- In the workflow dropdown, right-click any other workflow and choose **Append
  to Open Workflow** to copy it in without the list. It is unavailable while
  the open run is executing in another process (the CLI, or another window).
- In the workspace viewer, right-click a workflow file and choose **Append as
  Sub-workflow**.

To run a workflow beside the step that is running now instead of after it,
right-click the run you are viewing in the workflow dropdown and choose **Run
Workflow Alongside Current Step…** while the run is running a step. The step joins the parallel group that is running, or
turns the running step into a new group with `failFast: false`, and follows
the [parallel sub-workflow rules](#parallel-sub-workflow-steps): a child that
sets `merge: true` is refused beside a member that edits the run's checkout,
and a child naming a named worktree already in use fails when it starts. A
member that fails like that, or that cannot join for any other reason found
when it starts, fails alone under its `onFail` and never cancels the members
already running, even with `failFast: true`. It is unavailable while the run is
in its final step, or when `queue.maxParallelSteps` is 1.

The step's `workflow` path is relative to the workspace when the file is
inside it (in a multi-root workspace, prefixed with the folder name when the
file is outside the first folder), and absolute otherwise. A file outside the
workspace must be in an
[outside folder that agents get](/workflows/permissions#trusted-external-roots),
as the step needs one to start. ctrlyoke reads the file when you queue it, so a
file that does not parse, or that the step could not start from, is refused
right away instead of failing when the step starts. Queued onto a run that
executes in a worktree, the file is looked up from that worktree, as the step
will be, so a file that so far exists only on the run's branch can be queued;
it is written relative to the workspace, like any other file in it.

## In the step editor

Choose **Workflow** from the step-type picker beside the step editor's
collapse control to write a sub-workflow step, or click a workflow step in the steps
panel to edit it. A **File** / **Inline** switch above the fields picks the
form: a workflow file, or an [inline definition](#inline-definitions). The
File form shows:

- **Workflow file**: the path the step runs. Type it (backslashes become
  forward slashes), or use **Browse…** to pick it: VS Code opens its file
  picker, and the browser dashboard lists the workspace's workflow files.
  A typed path is checked after you pause typing and when you leave the field;
  a missing or unusable file shows an advisory error below it. This check does
  not change the path or prevent saving; launch preflight checks it again when
  the step starts.
  Either way a picked file is written the way **Append as Sub-workflow** writes
  it: relative to the workspace when it is inside it, else absolute. A file
  the step could not start from, such as one outside the workspace and the
  folders agents get, is refused with the message the step would fail
  with. A pick that finishes after you have moved to another step is
  ignored.
- **On Fail**: **Stop Workflow** (the default) or **Continue**, as `onFail`
  above.
- The step colour, when step colours are on. The step's name and its enable
  toggle are in the editor header, as for every step.

The Inline form shows:

- **New inline workflow** while the step has no definition. It opens an empty
  inline workflow; nothing is added to this workflow until you change it.
- Once the step has a definition, a summary card with its step count, harness,
  worktree and final step, and **Edit inline workflow →**. A step that has
  started shows **View run →** instead, which opens its child run; see
  [Viewing a child run](#viewing-a-child-run).
- **On Fail** and the step colour, as in the File form.

The steps, prompts, scripts and settings of an inline workflow are edited inside
it, not in the step editor.

**Run**, **Append** and **Update** save the step as
`{ type: workflow, workflow: <path> }`, plus the fields you set. The Inline
form's definition is saved as you edit it inside the inline workflow, not by
these buttons. A field you set back to its default is removed from the step.
The step's name, colour and enable toggle in the editor header belong to the
workflow step, not to the step inside it. Saving does not require the file check to pass;
a file that is missing or does not parse fails the step when it starts,
under its `onFail`. An inline definition with an invalid reference (see
[Inline definitions](#inline-definitions)) fails the same way.

Switching between **File** and **Inline** keeps what you entered in the other
form until you leave the step, but only the form shown is saved: saving
Inline replaces the file path, and saving File replaces the inline step.
**Move to Editor** is unavailable, as with a script draft, while the new-step
editor holds an unsaved workflow step.

### Copying a workflow into an inline step {#copying-into-inline}

The dashboard queue actions also offer the project’s workflows. Choose one to
review and queue an inline copy, or choose **Browse for a file…** to queue a
workflow file instead.

Instead of starting from nothing, copy a workflow into the step as an inline
definition:

- **Copy from existing…** (Inline form, while the step has no definition) lists
  the project's other workflows. The workflow being edited is not offered.
- **Inline a copy** (File form) copies the workflow file in the **Workflow
  file** field. It is disabled while the field is empty.

Neither changes anything yet. A confirmation first shows where the copy comes
from: a workflow file (edits made in the dashboard to that workflow's runs are
not included), or, for a workflow with no file, its latest run or draft. It also
lists what the copy leaves out:

- the file-level keys an inline workflow cannot hold (`$schema`,
  `schemaVersion` and the like);
- the source's trusted external roots. The copy uses this workflow's trust, so
  its references to files outside the workspace now need this workflow's
  approval;
- settings defaults that were not written by the author, by name. When the
  source did not record them, the list is marked as a guess;
- references that cannot be carried over. A path with no valid spelling inside
  this workflow disables **Copy into step**; a path that already pointed at
  nothing in the source is listed as a warning and copied as written.

Relative `./` and `../` references are rewritten so they still point at the same
files from this workflow. A workflow that cannot be copied, such as a file
that is missing or does not parse, shows the reason and changes nothing.

**Copy into step** puts the definition into the step as an unsaved edit and
switches the step to the Inline form. **Save** or **Update** writes it, and
undo works as for any other edit. A reply that arrives after you have moved to
another step or workflow is ignored.

A saved copied inline workflow offers **Refresh from <source>** while its source
still exists. Refresh shows the same copy report and confirms that it replaces
the inline workflow, including edits since the copy. Confirm adds the replacement
to the step draft; save or update to keep it.

## Editing an inline workflow {#editing-an-inline-workflow}

Choose **Inline** in the step editor, then **New inline workflow**, or
**Edit inline workflow →** on a defined step's summary card. The inline workflow
opens in place of its parent. A breadcrumb bar under the header starts with the
parent workflow's name and adds the inline workflow's label, such as
`Release › Verify`. The label is the step's name, otherwise the inline
workflow's own name (the name shown above its steps), otherwise the summary the
step list shows for an unnamed one, such as `Inline workflow: 2 steps`. The step
list row uses the same label. **Back**, on the
left of the breadcrumb, returns one level, and clicking a crumb jumps to that
level. The bar sits above any status banner, so a paused or read-only inline
workflow shows both. Text typed in the prompt editor for a new step stays
there as you open an inline workflow, go back, or switch workflows. A step you
were editing at a level is still selected when you come back to it.

Editing works as it does in the workflow itself: the steps panel, the step
editor, **Append** and the workflow properties panel all act on the inline
workflow.

- **Changes are written as you make them.** Opening an inline workflow writes
  nothing, and leaving it without a change discards it silently. Your first
  change adds the step to the parent workflow, and each later change is written
  to the parent as soon as you make it. The parent's history records these
  changes, so nothing needs saving to keep them.
- **Save writes a copy of the inline workflow.** As everywhere, **Save** in the
  header writes a copy of what you are looking at to a file you choose and
  never changes the files the workflow runs from. Here that is a standalone
  workflow file of the inline workflow alone: the values it inherits from the
  parent (execution settings, variables, trusted external roots) are written
  into the copy, and the dialog lists them. The parent is not changed and keeps
  its inline workflow; use **Extract to file…** instead to move the inline
  workflow into a file the step then runs. To save the whole workflow, go back
  to it with the breadcrumb bar and save there. Save is unavailable until your
  first change adds the inline workflow to its parent.
- **Undo** works within the level you are editing. Each change there is one undo
  step, and it is also one step in each level above, so undoing in a parent level
  reverts the nested change.
- **Inherited values.** A value the inline workflow does not set shows where it
  comes from: `from parent`, `from <ancestor>` for a value supplied further up,
  or `from settings` when no workflow above it sets it. Clearing a value removes
  this workflow's override; the inherited value is not written into the
  definition. An omitted worktree shows as **Parent's checkout**. Trusted
  external roots are read-only here and show the parent's set.
- **The rest of the header still works.** The workflow switcher lists your
  workflows, and choosing one opens it. **New**, **New From Template**, **Load
  from File** and **Import Run** leave the inline workflow only when the new
  workflow opens: cancel a picker and you stay where you were. Favorite,
  schedule, export and duplicate act on the workflow you name without leaving.
  Right-clicking the workflow name acts on the workflow the inline workflow
  belongs to. Deleting that workflow from here works as it does from the
  workflow itself: the inline workflow stays on screen, read-only, under the
  deleted banner until you restore the workflow or close it.
- **Run, Pause and Stop act on its Test run.** Run is **Test run** (the bug
  icon), and Pause, Resume and Stop control the inline workflow's active Test
  run (see [Test run](#test-run)). **Append Steps from File**, **Append as
  Sub-workflow** and **Duplicate Workflow** in the **New** menu are off.
  Browsing for a workflow file is unavailable too, but a typed path is kept.

### Test run {#test-run}

**Test run** (the bug icon in the header, where Run would be) runs the open
inline workflow on its own, isolated from the parent run, without changing it.
It runs the version the parent has saved, which is every edit you have made, so
it needs no Save. Hover the button for the reminder.

It works the same after the step has run: opening the inline workflow from a
started step, or looking at its child run, still offers **Test run**, which
tests the definition the parent holds in its own Test run lineage and never
changes the parent run or the child run on screen.

It is turned off, with a tooltip saying why, when the inline workflow has not
been added to its parent yet (make a change first), while a rejected edit is
being reloaded or a Test run is starting, or while one of its Test runs is
active. **Pause**,
**Resume** and **Stop** beside it control that active Test run without leaving
the inline workflow.

- **What runs.** The inline workflow with the settings it would inherit from
  each level above it, as a launch from the parent would give them. A Test run is
  an ordinary run: you can watch it, append or edit its steps, steer it and
  continue it. Those changes belong to the test run only; the parent's inline
  definition never changes.
- **It never locks the parent.** While a Test run is live or paused you can still
  view, edit, run, continue or Dry Run the parent, and keep editing the inline
  workflow. Later edits do not affect a test that is already running. Two Test
  runs of the same inline workflow cannot be live or paused at once. Moving the
  parent to Recently deleted, **Clear all**, or deleting its last run is refused
  while one of its Test runs is live.
- **Isolated checkout.** A Test run never works in the parent's checkout:
  - An inline workflow with its own managed worktree runs in a fresh managed
    worktree with the same base and setup, and never merges back. The branch is
    kept so you can look at the result.
  - A named worktree is treated the same way: a fresh worktree with the named
    one's base and setup. The named worktree itself is never reused.
  - An inline workflow that inherits its parent's checkout runs in a fresh
    worktree that starts from the parent run's branch tip when that branch still
    exists, otherwise from the parent's configured base or the checkout's `HEAD`,
    and uses the parent's setup. It never merges.
  - An inline workflow that works in the workspace checkout needs your
    confirmation first, which names the checkout. Declining cancels the test.
  - Everything the test launches inherits this: no descendant uses the workspace
    checkout, reuses a named worktree, or merges outside the test.
- **`$parent:` output.** When you test a top-level inline workflow opened from a
  run, `$parent:` and `priorContext: { parent }` read that run's output, as far as
  the workflow step could see it: the steps before it, as they stand when you
  press **Test run**. The run is only read; the test is not its child and never
  changes it. Every other Test run has no parent run to read: one opened from a
  draft, one opened inside another inline workflow (its parent is not a run), and a
  `finalStep` workflow while the run is not in its final-step pass. A step in those
  reading `$parent:` output fails with "this workflow was not started by a parent
  workflow". Before such a test starts, a confirmation lists each step that reads
  the parent and what it reads, and you can still run it.
- **Where Test runs appear.** Inside the inline workflow, the header's run
  segment, next to the workflow name, reads **Test runs** with their count
  (such as **Test runs · 4**). It opens the run list for this inline workflow's
  Test runs, newest first, named **Test run #N**, with the token, cost and time
  figures of any run list. They are not in the parent's run list.
  Opening one shows it as a level in the breadcrumb, such as
  `Release › Verify › Test run #2`; **Back** returns to the inline workflow it
  tested. While a Test run is on screen the run segment reads **Test run #N** and
  opens the same list. A Test run opens as soon as it starts, with the usual **Pause**,
  **Resume** and **Stop**. While it runs it also has a row under running
  workflows in the workflow dropdown, marked **Test**, with the same controls
  and a right-click menu. It has no Schedule or Favorites, since a Test run
  is started from its inline workflow. While a Test run of an inline workflow, or of one
  nested inside it, is
  live or paused, that step shows a **Test run** badge next to its run state. It
  is visible to every dashboard viewing the parent, and clicking it opens the run.
  `ctrlyoke history list --include-tests` lists them from the CLI, and
  `ctrlyoke status` labels an executing one "Test run of …".

### When the parent changes

- **Read-only.** When the step that holds the inline workflow starts in its
  parent run, the inline workflow is read-only and a banner says so. Once its
  child run exists, the same step opens that child run instead; see
  [Viewing a child run](#viewing-a-child-run). If the step ended before its child
  run started, the banner says that. The banner has **Edit in a new run**; see
  [Editing after a run](#editing-after-a-run).
- **Edit not saved.** If the parent workflow changed since you opened the inline
  workflow, or the step has started, your edit is not saved. A banner says so,
  and your input stays in the field so you can apply it again. Dismiss the banner
  when you are done with it.
- **Closed view.** If the parent workflow is deleted, or the step that holds an
  open inline workflow is removed or moved by another change, the view closes to
  the deepest level that still exists, with a notice.

### Dry Run inside an inline workflow

**Dry Run Step** on a step inside an inline workflow previews that step as its
child run will start it, with the settings and variables it inherits. The
whole-workflow Dry Run is not offered there: right-clicking the workflow name
acts on the workflow the inline workflow belongs to. The preview has no **Run workflow** button, and in the VS Code panel
it has no **Export** either.

## Outcomes, Stop, and Pause

A completed child completes the parent step. If the child fails or cannot
start, `onFail: stopWorkflow` fails the step and stops the parent; `continue`
records the failure and moves on. A stopped child always stops the parent,
regardless of `onFail`.

Stopping the parent stops its active child, and stopping the child directly
stops the parent; for a member of a `parallel` group, the parent stops once
the group's other members finish (see
[Parallel sub-workflow steps](#parallel-sub-workflow-steps)). Pausing the parent forwards the pause to the child, which
pauses at its next step boundary. The parent stays in its pausing state for as
long as the child is paused, because its current step is the child run.
Resuming the parent resumes the child, which continues its own run. A stop or
pause that arrives while the child is still starting, or still reconnecting to
its saved run, reaches it as soon as it starts; a child paused that early
pauses before its next step. Pausing or
resuming a child directly does not pause or resume the parent.

## In the dashboard

A workflow step's row has the workflow icon and its title on the first line, and
everything else below it, so a badge never shortens the title:

- **What it runs**: an inline prompt or script, an inline workflow's step count
  (`3 steps + final step`), or the referenced file and its step count.
- **Harness and model**, for an inline prompt (see below).
- **Progress and usage** of the latest child attempt, once there is one:
  `2 / 5 steps · 3:40 · 88.2k tks · ≈$1.20`. The cost is hidden when
  `ui.showCostEstimates` is off.
- **Chips**: the child's state once it settles, a lane's branch, the
  [step preset](/workflows/end-conditions#step-presets) a linked step comes
  from, warnings, and the step's own overrides: `on fail: continue`, an inline workflow's
  `max steps` or `usage guard` when they differ from what the child would
  otherwise use, and the execution properties it sets that differ from what
  it inherits (`agent`, `ec:` and so on, as on a prompt step).

Once the child run is created, use **Runs** to list its attempts and open one
to view its own output and steps. The parent's output shows a
[header and summary](#child-summary-rows) for each child run.

A child run has no row of its own in the workflow dropdown, even while it runs:
the parent's row under running workflows stands for it, with a warning badge
when a child needs input, is paused or has failed. Reach it from the step:
[Viewing a child run](#viewing-a-child-run) shows how. The one exception is a
child you continue on its own while its parent is not running. It keeps a row
marked **Sub-workflow** until it stops, so you can see it is running.

An inline step is titled by its `name`, or else by its prompt or script, with
the prompt or script below a name. An inline prompt shows the harness and model
it inherits, as an ordinary step in its place would, and is coloured by that
harness in the steps list, the chip rail and the output. Once its child's
prompt step starts, the row shows the harness and model the child is running
with, read from the child run, and is coloured by that harness. A child that
never started a prompt step keeps the inherited values.
A lane, an inline step with its own `worktree`, also has a worktree chip,
which names the whole branch: a named worktree's from the definition, a managed
one's once the child creates it. A lane
that completes but whose
`merge: true` ends `conflict` or `blocked` keeps its completed status and gets a
**Merge conflict** or **Merge blocked** chip; hover it for the reason and any
conflicting files. A clean merge adds no badge. In a parallel group's output,
each lane's chip filters its outcome block like any member's output.

### Child summary rows {#child-summary-rows}

Where a workflow step's output belongs, the parent's output pane shows each
child run the step started: one for each attempt when the step ran more than
once, and under its pass heading for a `finalStep`. It appears as soon as the
child starts and updates while it runs.

Each attempt opens with a step header like a prompt or script step's: its start
time, the workflow step icon, the step's label and name, `Attempt 2` when the
step ran again, and the harness and model of the child's latest prompt step.
Like any step header it has the hide and pin buttons, plus:

- **View N changes**, when the child changed files: see
  [Viewing and undoing a child's changes](#child-changes);
- **›**, which opens that attempt in place of its parent, as
  [Viewing a child run](#viewing-a-child-run) describes.

Under the header, the attempt's summary shows:

- its state, with a coloured icon, then how many of its steps have run
  (`3 / 5 steps`), how long it ran, its token total and, when cost estimates
  are on, its cost. These cover that attempt, including any workflows it
  started in turn. `+N follow-ups` counts queue steps added since the parent
  last settled that attempt; it resets when the parent settles the attempt
  again. `N nested` means the child started workflows of its own; open the
  child to see them;
- for a child with a worktree, its branch, the merge result and any conflicting
  files, as a warning when the merge did not land.

Below the summary, the parent shows the child's own output, drawn exactly as it
appears in the child.

- **Live output**: while the child runs, its last few entries (tool calls, file
  edits, script output) in a box of fixed height that shows the newest at the
  bottom. The box never changes height, so a running child doesn't move the
  rest of the output while you read it. Open the child to scroll through
  everything.
- **Latest output**: once the child stops, what it ended with. That is its
  final response in full; a script step's command, output and exit code; or,
  when its last step ran an end condition, the response the condition checked
  followed by the condition's command, output and result. When the child hit
  an error, or failed, the error is shown together with the entry just before
  it, so you can see what the child was doing when it failed.

**Hide** beside the **Live output** or **Latest output** label hides that
output for the attempt and keeps its header, summary and the label. The label
then reads **· hidden**, and **Show** brings the output back. The same choice is
a checkbox under **Sub-workflows** in the output pane's
[filter drawer](/guide/output#filtering-output). It applies to the run you are
viewing and is forgotten when you switch runs. **Open child run**, next to it,
opens that attempt, like **›** in the header.

A diff in it follows the output pane's collapse setting, and a script's output
shows its last 30 lines with **show full output**. The parent keeps only the
end of a very long script output; when it has cut some, a line above the
output says so, and the child has all of it. The child's output is read-only
in the parent: undo the child's changes from **View N changes**, or open the
child.

When the step fills the pane, its header and the state line stay pinned at the
top like any step's header and first prompt line.

A step that failed before any child run existed has nothing to open, so its
failure message stays in the output as a status line instead of a row.

### Viewing and undoing a child's changes {#child-changes}

**View N changes** on a workflow step's header opens the same workflow-level changes dialog
a top-level run has, listing the files that attempt changed, step by step. Its
steps are numbered by position (`Step 1`, `Step 2`, `Pass 1`). Undo and redo from
it restore the child's files only. A workflow the child started in turn is not
listed here; its count is shown as `N nested`, and you open the child to
reach it and its own changes. The steps of a child you have opened offer the same
change buttons.

The files are restored in the checkout the child ran in: its own worktree, or
when it has none the nearest parent's worktree, or the main checkout. Undo is
refused while the workflow tree is running, when a later step (of the parent or
another child) changed the same file so the change no longer applies cleanly, and
when that worktree has been removed. A run imported from another run is
read-only here: its children's changes cannot be undone. After an undo or redo,
the row's count and the dialog update.

### Viewing a child run {#viewing-a-child-run}

Open the child from its step in the parent's run: the **›** button at the end of
the step's row (or `Alt+Enter` on the focused row, `Option+Enter` on macOS) opens
the child run the step started, and **View run →** on an inline step's summary
card does the same. **Runs** lists the step's other attempts (see
[Runs of this step](#runs-of-this-step)). (Before the step has run, **›** and
**Edit inline workflow →** open its editable definition.) The child opens in place of its parent, under one breadcrumb bar
that runs from the top-level workflow down to the child on screen, for example
`Release — Run 7 › Verify › Smoke tests`. **Back** returns one level, and each
crumb jumps to its level. A step that ran more than once in this run (for
example after a **Continue from step**) adds the attempt to its crumb, `Verify
#2`, with a menu for the other attempts; a `finalStep` crumb shows its pass, such
as `Final Step Pass 2`, with a menu for the other passes. The step on screen
shows the attempt the parent step recorded. A step that has not run yet opens
its editable definition at the same address. A file-backed step opens once its
parent run has read and recorded the file.

### Following up a child {#following-up-a-child}

A file or inline child can be extended and corrected from its own view.
The child's definition lives in the root run's wrapper, as a recorded file copy
or an inline workflow, so changes there are saved to the parent run.
For a file child, the copy notice explains that edits never change the file and
stay in this run. A warning reports a changed or missing source file; **Re-run**
of the parent reads the file again and does not carry these follow-ups forward.

- **Steps that ran are read-only.** Pending steps can be edited, dragged and
  deleted, and **+ Add step**, insert and **Update** work on them. A step that has
  started can't be changed. The child's settings can be changed from its run
  view, except the ones that [lock once it starts](#editing-running-settings),
  and its name can't. In a file definition frame, trusted external roots are
  read-only and come from the file itself.
- **Append** appends the step to the child. It runs the next time the child runs,
  whether the parent re-enters the step or you continue the child.
- **Run** appends the step and continues the child on its own, in the checkout it
  ran in. **Continue** in the header does the same without a new step, for a
  child that stopped or failed, or that completed with a queued step still
  pending, and **Stop** stops a child you continued this way.
  Both are refused while the parent run is running in this window or another
  process; **Append** is not. Re-run, Resume of the parent and Schedule stay
  hidden, since they act on the parent. **Save** writes a copy of the child's
  workflow, follow-ups included, to a new file.
- **The parent does not re-run.** A follow-up changes what the child contains for
  the parent's _next_ run of this step, not what the parent already used. When the
  parent has moved past the step, a note on the child's view says so. For a file
  child, this note explains that the follow-up changes only this run's copy. A
  follow-up added to a `finalStep` child is part of its definition, so later
  passes of the `finalStep` run it too. For the same reason, a step that any
  earlier pass ran (or any other attempt of the same step) cannot be edited,
  removed or moved from another pass or attempt; steps none of them ran can.

Stop, steer and approvals appear only while the child is running in this
ctrlyoke window, and **Stop** stops that child only, not its parent. Selecting a
step opens it, its **›** button opens the run that step started, and **Runs**
lists its other attempts.

### Runs of this step {#runs-of-this-step}

**Runs** on a workflow step (and on a `finalStep` card) lists the step's child
runs. It appears when there is a choice to make: more than one attempt in this
run, or, for a step of the top-level workflow, other runs that may have run it;
the step's **›** button already opens its latest attempt. **This run** lists every attempt of the step under the run on screen,
newest first, with every pass of a `finalStep`; the attempt the step opens by
default (the one its record names) is marked _current_, and each entry shows its
state. **Other runs** lists, newest run first, the attempts of the same step in
the workflow's other runs. It appears only for a step of the top-level workflow:
below that, a step is identified by its position, and the same position in
another run can be a different step, so only the chain you are viewing is listed.
A draft offers only **Other runs**. ctrlyoke reads at most 200 other
runs (fewer when `runs.maxRuns` is lower). Choosing an entry opens the merged view
at that attempt.

### Deleting a child run {#deleting-a-child-run}

**Delete** beside an entry (or **Delete Child Run…** in the step's right-click
menu, for the attempt its **›** button opens) removes that attempt's folder (its output, history and
anything it ran below it) after a confirmation. The delete is permanent: it does
not go to Recently deleted and Undo does not bring it back. Nothing else changes.
The step's definition, the parent's record of the step and the step's other
attempts are untouched. If the deleted attempt was the one the step recorded, the
step shows its definition until it runs again; a view open on a deleted attempt
returns to the step's current attempt, or to its definition, with a short notice.
The delete is refused while the parent workflow is running, and for an attempt,
or any child run inside it, that is running or paused (stop it first). Any other viewer of the run is refreshed.

### Editing a running sub-workflow's settings {#editing-running-settings}

A sub-workflow that has started keeps its settings editable, like a running
top-level workflow's: harness, model, tools, MCP servers, variables, conditions,
and the rest. A step that has not run yet uses the new values when it runs, and
a step that already ran is unchanged. Inline and file sub-workflows work the
same way. The change is saved in the parent run's recorded definition of the
sub-workflow, so a file sub-workflow's file is never changed.

- **Dashboard.** Open the sub-workflow's run view and edit Workflow Properties.
  Undo and Redo work.
- **CLI.** Property overrides passed to `ctrlyoke continue --child` or
  `ctrlyoke append --child`, such as `--headless`, are saved into the child's
  definition, so they apply to its later steps and later passes too.
- **MCP.** An agent can change the child's default harness or model with
  `edit_step`, passing `index: "workflow"` and `run.child`; see
  [MCP tools](/reference/mcp-tools).

Some settings lock once the sub-workflow starts, because something already
depends on them. They show as read-only in Workflow Properties, with the
reason, and a CLI or MCP edit to one is refused with the setting named:

- `worktree`, because the sub-workflow's checkout already exists.
- The sub-workflow's name, which identifies its attempts.
- A file sub-workflow's `trustedExternalRoots`, because approvals belong to the
  file's identity.
- Its steps and `finalStep`, which you edit through the steps panel, and the
  run bookkeeping fields.

A change to a workflow's settings also reaches the pending steps of every
running sub-workflow below it that inherits that setting, at any depth, even
when the change is made from another process. Take a long workflow where later
steps need Playwright: enable the MCP server on the workflow, and each pending
step of its running sub-workflows gets it. A sub-workflow that sets the value
itself keeps its own. Changing the harness changes the model a sub-workflow
inherits, as it does at the top level, while a sub-workflow with its own model
keeps it.

A sub-workflow fills what it leaves unset from the global settings the run
started with, kept in the run, so changing a global setting mid-run does not
change it, and a sub-workflow that starts late in the run sees the same
defaults as one that started first. A **Re-run** keeps the settings of the run
it copies. A run started by an earlier version is converted the first time you
open it. The conversion uses the values its sub-workflows already launched with
and your current settings for anything no sub-workflow used, so steps that ran
are unchanged. Opened read-only (for example from `ctrlyoke history show`), such
a run is converted in memory and nothing is written.

In an imported run, settings edits work when the run can continue and are
refused when it is view-only; see [Export and import](/guide/export-import).

### Editing after a run {#editing-after-a-run}

Steps that already ran stay read-only; pending steps and follow-ups in a
file or inline child can be edited from its dashboard run view. A file child
shows this run's copy: changes stay in this run and never change its source file.
Its notice says when that file changed since it was read, or is missing; a file
outside the workspace and the run's checkouts, or larger than 1 MiB, is not
checked, so no notice or marker appears for it.
**Re-run** of the parent reads the file again, without this run's follow-ups.
The wrapper row and summary card show the copy's step count and a marker when
the source changed or disappeared. In a file definition frame, properties are
editable except trusted external roots; in run mode, properties are editable
except the [locked ones](#editing-running-settings).

To change an inline workflow for a new parent run, choose
**Edit in a new run**, in the breadcrumb bar of a child run or in the read-only
banner of a started step's definition, to change that inline workflow for the
next run. ctrlyoke prepares an unstarted run of the parent and reopens the same
inline path in it, editable. The run you were looking at is left as it was.

It reuses the newest unstarted run of the workflow when the inline workflow there
is identical to the one on screen. Otherwise it makes a new run from the one you
were viewing, so you never land on a different definition than the one you saw.
It is refused while the workflow is running, like any new run. A step that runs a
workflow file has no copy yet in the new run: it opens with that step
selected so you can open its file.

A child run has no independent lineage, so the header never offers
**Re-run** on it. To test an inline child on its own, open it inline from its
parent and use [Test run](#test-run) there, whether or not the step has started
in its parent run. A child that
runs a workflow file has **Test run** once its parent run has read the file.
It tests this run's copy, including follow-ups and nested file copies, using
the file's own settings and reference base. Before that, open the file to run
it on its own. You
can [continue a file or inline child directly](#continuing-a-child-run-directly), or continue
the parent run instead.
A child run cannot be re-run on its own: the dashboard offers no **Re-run** for
it, `ctrlyoke rerun` has no `--child` option, and `ctrlyoke run --child` is
refused. Re-run its top-level workflow instead.

In a [Dry Run](/guide/dry-run#workflow-steps), a workflow step that runs a file
is a single **Runs** _file_ entry: the child's steps, harness and model are not
previewed, because the child resolves them when it starts. A full inline workflow appears as a collapsible entry with its step count in the dashboard; expand it to inspect its steps, including nested inline workflows. The CLI displays these steps indented. A single-step inline definition is
previewed as the prompt or script it holds, built the way its child run will
be: with this workflow's settings and variables, substituted once, and with
`$previous`-style references left to the child run. One with its own managed
or named `worktree` is marked as running in its own worktree. This holds for
the whole-workflow Dry Run, for **Dry Run Step**, and for the step in the editor
in either form.

If a child tries to launch a workflow already active earlier in the same chain,
the step fails with a cycle path. Reusing a workflow after an earlier child has
finished is allowed.

When a parent run resumes a step that already started a child, ctrlyoke reconnects
to that child run. Completed children settle the parent step without running again;
stopped, failed, or interrupted children continue from their saved run. A stopped
child runs the step its stop interrupted again, unlike continuing a stopped
workflow on its own, which moves on past that step. Starting an explicit new run
from the parent definition starts a fresh child. Each `finalStep` pass has its own
child run; continuing a pass that was stopped reconnects to that pass's child.

### Continuing a child run directly {#continuing-a-child-run-directly}

A file or inline child, including descendants below file children, can be
continued directly from the CLI:

```bash
ctrlyoke continue --workflow <workflowKey> --run <runRef> --child <selector>
ctrlyoke append followup.ctrlyoke.yaml --workflow <workflowKey> --run <runRef> --child <selector>
```

`append` saves the new steps in the parent run's recorded definition, then continues
the child and runs them. File-child follow-ups stay in that run only: continuing,
rewinding and later final-step passes reuse them without reloading the file.
Re-run of the parent reads the workflow file again. Inline-child follow-ups are
included in a new run seeded from the parent.
The JSON result includes `child`, ready to paste into `--child`. A selector is
`<segment>[#<attempt>][/…]`; omitting an attempt selects the latest attempt.
The root must have stopped, and another process must not hold the tree lock.
Continuing the child leaves the parent's execution settled. Workflow property
overrides passed to `continue --child` or `append --child`, such as
`--headless`, are saved in the addressed child's recorded definition.

While the child runs, the parent run cannot be continued, re-run or started
again: each is refused with "A sub-workflow of this run is running; wait for it
to finish or stop it first". If the child pauses, for example at a usage-guard
limit, resuming it continues it in place under the same rules. Stopping a child
also stops any sub-workflow running below it. If the process running the child
crashes or is force-quit, the child is marked stopped the next time ctrlyoke
starts or a run of that workflow starts, and you can continue it again.

`step edit`, `step remove` and `step reorder` accept the same `--child`
selector to save changes to pending steps without continuing the child. Their
JSON results include the resolved `child` selector. These definition writes are
allowed while the root runs or another process holds the tree, including during
a direct child continue; `append --child` and `continue --child` still refuse
then because they run work. `continue --child` also runs queued enabled steps on
a completed child. `ctrlyoke rerun` has no `--child` option, and `ctrlyoke run
--child` is refused. Direct continuation from MCP is not available. Continue the
parent to reconnect to a stopped child through its launching step instead.

An agent can also pass `run: { workflowKey, runRef, child }` to MCP
`append_step`, `edit_step`, `remove_step` and `reorder_steps` to change a file
or inline descendant of its attached run. The same lane restriction as reads applies:
a parallel member can reach children started by its own step or before its group,
never another lane's children. These tools save changes without continuing a child.
Started steps stay fixed; the child's final-step definition is editable only before
its first pass starts. Changes to a final-step child's pending work persist into
later parent passes.

The agent running inside a child can append, edit, remove and reorder its own
pending steps over MCP. These changes are saved in the parent run's definition
(the snapshot for a file child, the inline workflow for an inline child); a `finalStep` child's changes apply to later
passes. A reorder that splits a parallel group or moves a started step is refused.
The child keeps its recorded launch context. The launch record covers:

- `./` and `../` references resolve from the same folder as when it launched,
  and trust approvals come from the same workflow file.
- A child without its own `worktree` runs in the checkout its parent ran in,
  such as the parent's managed worktree. A child with a worktree reuses it, as
  described in [Execution directory and worktrees](#execution-directory-and-worktrees).
- A workflow step inside it still refuses a file already active above it.

To look at a child without changing it, use the dashboard's
[Viewing a child run](#viewing-a-child-run), or from a shell
`ctrlyoke history show --workflow <workflowKey> --run <runRef> --child <segment>[#<attempt>]`
(`history steps` takes the same selector); see
[Inspecting a child run from an agent](#inspecting-a-child-run-from-an-agent).

## Using child output in later steps

`$previous` and `$step:N` count a workflow step as one step, whatever the child
runs. They include the workflow step's metadata (the workflow file, the child's
`workflowKey` and `runRef` of the run that holds the child, the `child` selector
that names it inside that run, and its outcome; for a child with a worktree, also
its mode, branch, base, tip, files changed and merge result) and the full
output of each child step, including nested child output. Use `:summary` to
bound the output while retaining the child metadata and recent step summaries:

```yaml
steps:
  - type: workflow
    name: checks
    workflow: workflows/checks.ctrlyoke.yaml

  - prompt: |
      Review the child run results:
      $step:summary:1
```

The `:summary` form shares the existing summary budget with other summarized
prior context. When a summary cuts a field short inside a child step, its
truncation marker (`omitted=… omittedBytes=…`) carries a `readOutput` hint naming
the `read_output` call that reads the rest, as the marker for a whole omitted
child step does; markers on the parent's own steps stay as they are.

A workflow step that fails before a child run exists (an unresolvable path, a
cycle, a bad inline definition, a dirty parent checkout, a refused launch) still
has output, so `onFail: continue` does not hide it from later steps. Its
metadata carries the outcome `failed` and the failure message in a `<failure>`
element, with no `workflowKey`, `runRef` or `child` and no child steps. There is no child
run to read, so it has no `readOutput` hint either.

## Reading the parent's output {#reading-parent-output}

A child can read the output of the workflow that launched it. Put `parent:` in
front of a [prior output selector](/workflows/context-files#prior-output-references):

| Token                                       | Includes                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `$parent:previous`, `$parent:previous:3`    | the parent's last 1 or 3 outputs before this step                      |
| `$parent:step:1,3,4-5`                      | those parent steps, by the parent's own step numbers                   |
| `$parent:all`                               | every parent step before this step                                     |
| `$parent:finalStep`, `$parent:allFinalStep` | the parent's final-step passes that finished before this step launched |

Add `summary` after the kind for a bounded excerpt, as in `$parent:step:summary:1-3`.
The property form takes the same selectors a step's `priorContext` does: a keyword,
`{ previous: N }`, or step numbers such as `[1, 3]`.

```yaml
priorContext: { parent: previous }
```

"Before this step" means the parent steps that finished before the child was
launched:

- A queue child sees the parent steps before it. A member of a `parallel` group
  sees only the steps before its group, so it cannot read a sibling or itself.
  Authoring validation flags such a reference before the run.
- A child in the parent's `finalStep` sees every queue step and the final-step
  passes that finished before it.
- A stopped child that is continued keeps the view it launched with, even if the
  parent has gained steps or passes since.

This works for file children and inline children alike. A reference that falls
outside the visible steps fails the child at dispatch and names the step numbers
it could not read.

```yaml
steps:
  - prompt: Plan the change and list the files it touches.

  - type: workflow
    name: implement
    workflow:
      prompt: |
        Implement the plan from the parent run:
        $parent:previous
        Stay within the files named in the plan:
        $parent:step:summary:1
```

Two cases fail rather than read anything. A run that no parent started, such as
a file you run directly, fails with "this workflow was not started by a parent
workflow", and `ctrlyoke validate` warns about a `$parent:` reference in a file
that is not meant to run as a child. A child whose parent view was not recorded,
such as a run imported without it, fails with "Parent output is unavailable".

An agent working through the MCP tools cannot add a `$parent:` reference or a
`{ parent }` priorContext. `append_step` refuses them, and `edit_step` refuses
any new one; the workflow author writes them in the file.

## Inspecting a child run from an agent

When a step needs more detail than prior context includes, call MCP
`read_output` with the `workflowKey`, `runRef` and `child` selector from the
workflow step's `childRun` metadata. The `workflowKey` and `runRef` name the run
that contains the child; the `child` selector names the child within it.
`workflow_status` accepts the same `run` object (`{ workflowKey, runRef, child }`)
to list the child's steps first. Both tools accept this attached run itself and runs started by
this workflow's sub-workflow steps, including descendants at any depth; `indices`, `cursor`,
`limit`, and `tail` work as usual.

```json
{
  "run": {
    "workflowKey": "<workflowKey>",
    "runRef": "<runRef>",
    "child": "<selector>"
  },
  "indices": [1],
  "tail": 4000
}
```

A step that failed before a child run existed has no `child` selector and no
child steps to read; its failure message is its output.

From a shell, use the main checkout as the CLI directory, especially when the
step runs in a managed worktree:

```sh
ctrlyoke history show --workflow <workflowKey> --run <runRef> --child <selector> -d <main checkout>
```

## Extracting an inline workflow to a file

Use **Extract to file…** on an inline workflow's summary card, enter a workspace-relative workflow file path, and review the preview before confirming. Extract creates a new file and never overwrites an existing one. The wrapper then points to that file.

An inline child inherits its parent's authored execution defaults and variables, while a file child does not. Extract writes missing inherited execution keys and variables into the file to preserve that behavior; the preview lists their names without their values. Paths are rebased, and unresolved references are reported. Settings defaults are not intentionally baked in, and behavior can still differ across settings or checkouts.

The parent's external-root restriction is carried into the file, but approvals do not transfer to its new identity. External roots and secret grants may need approval again. If the same trust scope cannot be preserved, extraction is refused. Undo restores the inline definition in the parent but leaves the created file.
