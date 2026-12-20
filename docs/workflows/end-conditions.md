# End conditions and pre-conditions

Script gates make workflows react to project state instead of trusting the model to declare success.
You can write them in the workflow file or set them from the Validation tab of the
[Workflow properties panel](/workflows/properties-panel#validation).

## End condition

An end condition runs after a prompt step completes.

```yaml
endCondition:
  script: npm test
  timeoutSec: 60
  maxRetries: 2
  retryPrompt: |
    Validation failed.
    stdout:
    $endCondition:stdout

    stderr:
    $endCondition:stderr
```

A failed validation is re-prompted while retry budget remains. With `onFail`
left unset, a `retryPrompt` turns on retries, but only with a budget: set
`maxRetries` above 0 on the condition or in `defaults.endCondition.maxRetries`.
With `onFail: retry`, no template is required: ctrlyoke sends a fallback prompt
containing the expected and actual values and script output. The implicit retry
limit is one when `onFail: retry` is set and `maxRetries` is omitted. When the
budget runs out the step fails and the workflow stops. An explicit `onFail`
always wins over a `retryPrompt`: `onFail: stopWorkflow` stops at the first
failure, and `onFail: continue` skips retries and advances immediately.

`onPass: retry` works in the other direction: it re-prompts when a passing
validation means the step should keep working. Pass retries use
`passRetryPrompt`, then the default pass-retry prompt from settings, and finally
the step's own prompt when no template is configured. They reuse the same
`maxRetries` budget as failure retries and the same session by default.

`maxSteps` is a separate run-wide cap on entries in the workflow's `steps`
array. It counts queued steps regardless of whether the workflow author, an
agent, or the dashboard added them, but it does not count `finalStep`
iterations or end-condition retries. A workflow can set `maxSteps: -1` to
override a numeric global `queue.maxSteps` cap. See [Dynamic workflows](/workflows/dynamic-workflows)
for the cap and append behavior.

When a pass-retry budget is exhausted while validation still passes, the step
succeeds and the workflow advances. If a re-evaluation inside the pass-retry
loop fails, the normal `onFail` action handles that result.

For example, this keeps asking for a regression test until the test actually
fails, then advances to the next step:

```yaml
steps:
  - prompt: Write a regression test for issue #123. Do not fix the bug.
    endCondition:
      script: npm test
      onPass: retry
      onFail: continue
      maxRetries: 3
      passRetryPrompt: |
        npm test still passes, so the new test does not reproduce the bug.
        Strengthen the test until it fails for the right reason.
```

This `onPass: retry` plus `onFail: continue` combination is the regression-test
recipe: keep working while the condition passes, and advance once it fails.

A condition script runs with the workflow's variables and
[`CTRLYOKE_STEP_START_HEAD`](/workflows/variables#step-start-head), the commit
`HEAD` pointed at when the step started, as environment variables.

## Important fields

| Field                  | Meaning                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `script`               | Command or script path to execute (required)                                                                                                                                                                                                                             |
| `env`                  | Extra environment variables for the script. Secrets only as `${secret:NAME}` values                                                                                                                                                                                      |
| `timeoutSec`           | Timeout in seconds. Defaults to the `execution.scriptTimeoutSec` setting                                                                                                                                                                                                 |
| `shell`                | Shell for inline command text, e.g. `pwsh`, `bash`, `cmd`. Ignored for script files                                                                                                                                                                                      |
| `compareSource`        | Which output to compare: `exitCode` (default), `stdout`, `stderr`                                                                                                                                                                                                        |
| `operator`             | How to compare: `eq` (default), `ne`, `contains`, `notContains`, `gte`, `gt`, `lte`, `lt`, `matches`, `isEmpty`, `isNotEmpty`                                                                                                                                            |
| `expected`             | Value to compare against. Omit it to pass on exit code 0                                                                                                                                                                                                                 |
| `ignoreCase`           | Case-insensitive text compare (string operators only)                                                                                                                                                                                                                    |
| `maxRetries`           | Shared retry limit across pass and failure retries. `0` = none, `-1` = unlimited, max `100`. Unset: `1` when `onPass`/`onFail` is `retry`; otherwise the configured default applies only when this condition has its own `retryPrompt`, and the limit is `0` without one |
| `retryPrompt`          | Optional template sent after validation failure; `onFail: retry` uses a fallback prompt when no template is configured                                                                                                                                                   |
| `passRetryPrompt`      | Template sent after validation passes with `onPass: retry`                                                                                                                                                                                                               |
| `resumeSessionOnRetry` | Whether retries stay in the same conversation (default `true`)                                                                                                                                                                                                           |
| `onPass`               | `continue` (default), `retry`, or `stopWorkflow`                                                                                                                                                                                                                         |
| `onFail`               | `continue`, `retry`, or `stopWorkflow`. Unset: retries when `retryPrompt` has a retry budget, otherwise `stopWorkflow`                                                                                                                                                   |

Every `matches` comparison runs in an isolated worker. Its deadline is set by
`execution.regexTimeoutSec` (default 10 seconds). A timeout or worker failure is
an evaluation error routed through the step's `errorBehavior`; it does not count
as a failed comparison and does not trigger `onFail: retry`.

`endCondition` and `preCondition` can also be set once at the workflow level (or
in the `defaults` settings) and are inherited by every prompt step. Set either to
`null` on a step to switch an inherited condition off.

In Workflow Properties, the Pre-Condition and End Condition pickers offer None, the fitting presets, and Custom. The workflow's own presets come first, then your library's and the built-ins' that the workflow doesn't define, each marked **From your library** or **Built-in**. Selecting a preset keeps a reference; picking a library or built-in one also copies it into the workflow's `conditions` in the same change (keeping its `mcp` setting), so the file stays self-contained. A name the workflow already defines is its own, even when that preset doesn't fit the field. Customize makes an independent condition. Settings defaults remain plain conditions. When no preset fits the field, the dropdown reads **No condition preset can be used as a pre-condition** (or an end condition) and offers **Manage presets…**, which opens the Condition Presets card in Settings.

Workflows can also define named [condition presets](#condition-presets) for
MCP agents to attach to queued steps. Presets keep condition scripts under the
workflow author's control while letting an agent choose a gate per step.

## Condition presets {#condition-presets}

Settings can hold a `conditionPresets` library and a `defaults.conditions` list of built-in or library names. When a source workflow omits `conditions`, checked presets are copied into each new run or draft; an explicit map, including an empty one, takes precedence. Unknown names are skipped with a warning. The source file is not rewritten, so save the presets into the workflow for portability.

The built-in end-condition preset `committed` checks for a clean Git working tree with `git status --porcelain` and retries twice with a prompt to finish, test, and commit the work. Despite its name, it passes a step that changed nothing, so use it for steps that may legitimately change nothing, such as reviews or planning. Use the end-condition preset `made-commits` for steps whose job is to change code: it requires a new commit since the step started and a clean working tree. If the step made no commit or left uncommitted changes, it retries twice and includes the reason in the retry prompt. There is no way for a step to pass by saying that no change was needed.

The pre-condition presets `clean-tree` and `no-git-operation` check the repository before a step starts. `clean-tree` requires no uncommitted changes. `no-git-operation` requires that no merge, rebase, cherry-pick, revert, or `git am` operation is in progress. If either pre-condition fails, it stops the workflow before the prompt runs. The end-condition preset `no-conflict-markers` checks changes since the step started for unresolved Git conflict markers. If it finds any, it retries twice and includes the matching lines in the retry prompt. It ignores other whitespace errors reported by `git diff --check`.

For example, require a clean starting tree, then require the step to make a commit:

```yaml
conditions:
  clean-tree:
    usedAs: preCondition
    script: ctrlyoke:clean-tree
    compareSource: stdout
    operator: isEmpty
  made-commits:
    usedAs: endCondition
    script: ctrlyoke:made-commits
    compareSource: stdout
    operator: isEmpty
steps:
  - prompt: Implement the requested change and commit it.
    preCondition: { use: clean-tree }
    endCondition: { use: made-commits }
```

Every built-in preset except `committed` runs a [built-in check](#built-in-checks), which is why its script reads `ctrlyoke:<name>` instead of a shell command.

A preset can carry a `description`: help text shown on its row in the dashboard, in the pickers that attach it, and to agents in `workflow_status`. It is not part of the condition, so a step that uses the preset does not carry it.

Templates can copy built-in presets into a new workflow with `_templateMeta.conditions`; the workflow holds an editable copy.

The condition preset library and defaults for new workflows live in the **Condition Presets** card on **Settings > Workflow > Definitions**. It lists the built-ins first, read-only, then your labelled User and Workspace library presets. Edit, rename or delete a preset in the scope that holds it; Add and Duplicate create presets in the selected scope. If both scopes have the same name, edits and deletes use the selected scope's copy first. Default checkboxes edit the active scope's own list. The checkbox on each row means "default for new workflows": it adds or removes the name in `defaults.conditions`. A checked name that is neither built-in nor in the library is flagged as unknown and ignored, with a **Remove** button. In a wide drawer the list sits beside the selected preset's editor; in a narrow one each row expands in place. Workspace-scope presets are scripts copied into every new workflow, so they need workspace trust like the other workspace condition defaults.

The **Default Pre-Condition** and **Default End Condition** cards on the same page offer **None**, the built-in and library presets that fit the field, and **Custom**. Choosing a preset stores a reference, such as `defaults.endCondition: { use: committed }`, and shows the preset read-only with its params and, for an end condition, retry overrides; **Edit preset** scrolls to the **Condition Presets** card. Each new run or draft gets the reference plus a copy of the preset in its `conditions`, even when the workflow has its own map. If the workflow already defines a different preset with that name, the run gets the resolved condition instead, so the default always means the preset you picked. A default naming a preset that no longer exists is shown with a warning and copied into new runs as written, where it fails like any missing preset. In Workflow Properties, **Set as Default** is offered for a built-in or library preset the workflow holds unchanged.

The **Condition presets** section on Workflow Properties → **Definitions** lets you add, edit, or remove presets. It lists the built-in presets, then your library, then presets only this workflow defines (labelled **Workflow only**). The checkbox on each built-in or library row means "included in this workflow": checking it copies the preset into the workflow, and unchecking removes it, even while steps still reference it. An unchecked built-in or library row is a read-only preview. A **Workflow only** row has no checkbox and is removed with its delete button instead. Every row has a duplicate button that makes a workflow-only copy under a new name. A row for a name the workflow already has shows the workflow's own copy. A differing workflow copy is marked **Differs from built-in** or **Differs from library**; **Reset** replaces it with the source and can be undone. A **Workflow only** preset can be saved to the User or Workspace library with **Save to library** (User is selected initially). **Open library** in the section header opens the library in Settings. These actions are also available for inline workflows. The count in the section header covers only the workflow's own presets. **Edit preset** in a reference opens its row there. Changes apply to every step that uses the preset; removing it leaves existing references with a warning. **Reset all to defaults** restores the seeded defaults and keeps referenced workflow presets, including their edits; inline workflows keep only referenced presets.

You can also declare presets in the workflow's root `conditions` map. The scripts and their
execution settings come from the workflow author; an MCP agent names a preset
when appending or editing a step and cannot supply or change its script. Each preset requires `usedAs`: `endCondition`, `preCondition`, or `any`. The chosen kind limits actions and retry fields; `any` requires an explicit `onFail` because the defaults differ. Existing workflows migrate automatically.

```yaml
conditions:
  committed:
    usedAs: endCondition
    script: git status --porcelain
    compareSource: stdout
    operator: isEmpty
    maxRetries: 2
    retryPrompt: |
      Finish the work, run its gate, and commit your own files.
      $endCondition:stdout
```

A workflow author can attach the preset by name:

```yaml
conditions:
  committed:
    usedAs: endCondition
    script: git status --porcelain
    compareSource: stdout
    operator: isEmpty
steps:
  - prompt: Implement the next planned change
    endCondition: { use: committed }
```

Use the same form on a parallel member, on `finalStep`, or at the workflow
root for steps to inherit. A `preCondition` accepts presets declared for
`preCondition` or `any`. An `endCondition` accepts `endCondition` or `any`
presets and can override `retryPrompt`, `passRetryPrompt`, and `maxRetries`
within the preset's retry budget. Declared `params` become environment
variables. Authored params and retry overrides support `{{var}}` substitution.

Authored references are saved as written. They resolve against the current
workflow's `conditions` map, including when a step inherits a root reference.
An inline workflow uses its own map for the references it writes; its child run does not seed that map from settings. A root
`endCondition` or `preCondition` reference that an inline workflow inherits is
written in the parent, so it uses the parent's preset, even when the inline
workflow declares no presets or declares a different preset of the same name.
If the parent cannot resolve it, the inherited condition is reported as
unresolved and the inline workflow's own presets never stand in for it.
Settings defaults accept full conditions.

Loading and dry runs warn when a preset is missing or the reference cannot
be applied. At execution time the affected phase reports an internal error
and follows the step's [error behavior](/reference/workflow-schema#error-behavior).
The default stops the workflow.

### Picking a preset in the step drawer {#picking-a-preset}

On the Validation page of the step properties drawer, the Pre-Condition and End
Condition selects list the workflow's presets, then your library's and the built-ins', next to Inherit, None and Custom. Picking a library or built-in preset in a step copies it into the workflow's `conditions` when you save the step (**Update**, **Save**, **Run**, **Append**, the final step's save or a multi-step edit), in the same change and the same undo entry. Until then the drawer shows the preset as usual, with no warning, and **Cancel** leaves nothing behind. A name the workflow already defines is its own and is never replaced. Inside an inline workflow the preset is copied into that definition's own `conditions`, and a step preset being edited keeps it in its own carried `conditions`, never in the workflow.
Only presets whose `usedAs` fits the field are listed, and Inherit names an
inherited preset, for example "Inherit (committed)". Choosing a preset writes a
`{ use: name }` reference to the step, not a copy, so editing the preset in the
workflow file changes the step too. The drawer then shows the preset's script
and comparison read-only, one input for each declared `param`, and, for an end
condition, the `retryPrompt`, `passRetryPrompt` and `maxRetries` overrides
(`maxRetries` can only lower the preset's budget). **Customize** copies the
preset into the Custom form for that step, which then stops following the
preset. **Edit preset** opens the workflow file. A reference to a preset the
workflow doesn't define, or one that doesn't fit the field, keeps its value and
shows a warning. With several steps selected you can choose a preset (every
step gets the same reference), but Custom, params and overrides are available
for one step at a time.

An agent also attaches the preset by name:

<!-- no-validate -->

```json
{
  "prompt": "Implement the next planned change",
  "endCondition": { "use": "committed" }
}
```

The MCP tools materialize the preset onto the step when it is queued, so later
changes to the workflow preset do not affect that step. Attaching a preset
replaces a workflow-level condition the step would otherwise inherit. The agent
may supply declared `params` and override retry text or `maxRetries`, but the
retry count cannot exceed the preset's effective retry budget. Parameter values
become environment variables and are not inserted into the script; preset scripts
must quote them, for example `"$BUG_FILE"`. MCP-supplied values stay literal. A parameter name cannot collide
with a key set by the preset's own `env`.

See [MCP tools](/reference/mcp-tools#append-step) for the `append_step` and
`edit_step` fields.

Condition presets default to available for MCP agents. Set `mcp: false` to
hide a preset from agents; authored references still resolve normally. Library
copies retain this setting.

## Step presets {#step-presets}

A step preset is a reusable whole step, declared in the workflow's
`stepPresets` map, the workspace settings library, or the user settings
library. Built-in presets are also available in the dashboard. When names
overlap, the workflow map wins, followed by the workspace library, user
library, and built-ins.

The built-ins are `fix-tests`, `fix-lint`, `fix-build`, `review-changes`, and
`merge-branch`. Each one asks the agent to commit its work and ends with the
built-in `committed` end condition, which is copied into the workflow's
`conditions` along with the preset. The `merge-branch` preset asks for `branch`
and defaults it to `main`, and `review-changes` asks for `base` and defaults it
to `main`.

Save a step with **Save as preset** from its menu or the editor header. Choose
whether it belongs to this workflow, your user library or the workspace
library. `{name}` placeholders in the step can be declared as params; adding
the preset asks for declared values, and a param without a default is
required. In script presets, declared params replace matching placeholders in
existing env values (inline scripts) or reference params (script references).
For inline scripts, params without a matching env placeholder become
environment variables. Condition presets
referenced by a saved step travel with the preset and are added to the target
workflow when it is used.

Choosing a preset in the **Add step** menu inserts a linked step, copying the
preset into the workflow's `stepPresets` first when it came from a library or
the built-ins. An inline script preset whose params become environment values
is inserted as an ordinary copy. Click the preset chip on a linked step, or choose **Edit
Preset…** in its menu, to edit the preset.

The dashboard's **Add step** menu groups presets by prompt, script and
sub-workflow steps. **Manage presets…** opens the Step Presets card on
**Settings → Workflow → Definitions**, where you can edit library entries. In
Workflow Properties, open **Definitions** and expand **Step presets** to edit
this workflow's own entries. **Edit step** opens the saved step in the
editor; **Save** writes the edited step back to its preset, preserving its
description, params and agent setting. Renaming a preset keeps pending linked
steps linked to the new name. Deleting or removing a preset that linked steps
use asks for confirmation and names those steps.

Set `mcp: false` on a preset to hide it from agents using MCP. MCP queueing
uses only the target workflow's `stepPresets`. Define or copy a preset into
the workflow before an agent can queue it. An agent's `append_step` call can
name a preset and supply its params, but the preset provides the whole step. Carried condition presets are added along with
the queued step.

### Linked steps

```yaml
stepPresets:
  changelog-commit:
    description: Update the changelog and commit
    params:
      area: { description: What changed }
    step:
      name: Changelog ({area})
      prompt: Add a CHANGELOG entry for the {area} change, then commit...
steps:
  - prompt: Implement the parser change...
  - preset: changelog-commit
    params: { area: parser }
  - prompt: Implement the CLI change...
  - preset: changelog-commit
    params: { area: CLI }
```

A reference resolves against its definition's own map. A single-step inline
root uses its containing definition's map; a multi-step inline definition and
a file child use their own maps. There is no fallback to the library or
built-ins. Choosing a library or built-in preset copies it into the appropriate
map so the workflow remains self-contained.

Preset edits update linked steps while they are pending, including during a
run. A step freezes at its first attempt and retries use the frozen content.
`finalStep` stays linked and uses the current preset on each pass. An unknown
preset or missing required parameter produces a warning, prevents launch and
fails `ctrlyoke validate` (disabled steps are allowed).

The editor's banner offers **Params**, **Edit preset**, **Unlink** and, for a
rewound frozen step, **Relink**; see [Linked steps in the prompt editor](/guide/prompt-editor#linked-steps).
Copying and pasting keeps the link when the destination has a matching preset;
otherwise it pastes the expanded step. Renaming retargets pending references.
Deleting or removing a referenced preset asks for confirmation and detaches
its linked steps. Preset edits and their updates to linked steps are undoable.

## Comparing output {#comparing-output}

A condition with no `compareSource`/`operator`/`expected` **passes when the script
exits 0**. To compare stdout, stderr or the exit code against an expected value
instead, state all three parts:

```yaml
endCondition:
  script: npm test
  compareSource: stdout
  operator: contains
  expected: "0 failing"
```

Every operator and comparison rule is described in
[Script steps and condition scripts: Comparing output](/workflows/script-steps#comparing-output).

## Pre-condition

A pre-condition runs before a prompt step and decides whether to run the prompt, skip it, or stop the workflow. It uses the same script and comparison fields as an end condition (no retry fields).

```yaml
preCondition:
  script: npm run lint
  onFail: stopWorkflow
```

| Field    | Values                                                             |
| -------- | ------------------------------------------------------------------ |
| `onPass` | `continue` (default, run the prompt), `skipPrompt`, `stopWorkflow` |
| `onFail` | `continue`, `skipPrompt` (default), `stopWorkflow`                 |

`onFail: continue` makes the pre-condition advisory: the prompt runs anyway, and
its output is still available through `$preCondition:*` references.

## How scripts run {#how-scripts-run}

Condition scripts are resolved and run exactly like script steps: a file path is
looked up in the execution directory, the workspace root, `.ctrlyoke/` and
`~/.ctrlyoke/scripts/`, and anything else runs as a shell command. Condition
scripts always run headless. A script that cannot be run at all is an internal
error handled by `errorBehavior`, not a failed validation. See
[Script steps and condition scripts: How scripts run](/workflows/script-steps#how-scripts-run).

### Built-in checks {#built-in-checks}

A `script` of the form `ctrlyoke:<name>` runs a check that ctrlyoke ships and
runs itself, instead of a file or shell command:

```yaml
endCondition:
  script: ctrlyoke:<name>
  compareSource: stdout
  operator: isEmpty
```

A built-in check runs inside ctrlyoke with no shell and no child process, so it
behaves the same on Windows, macOS, and Linux, and in the extension, the CLI,
and the hosted server. It produces output and an exit code like any script, so
`compareSource`, every operator, and the `$endCondition:*` references work the
same way. Its params are read directly instead of through environment
variables. The whole script must be the reference: any script that starts with
`ctrlyoke:` is treated as a built-in check, so `ctrlyoke:<name>` followed by
anything else is an error, not an ordinary script.

Every built-in check prints nothing when it passes and the reason when it
fails, so pair it with `compareSource: stdout` and `operator: isEmpty`, and
`$endCondition:stdout` in a retry prompt shows the agent what went wrong. Each
one fails outside a Git repository. Git runs with `LC_ALL=C`, so its output is
never localized.

| Check                          | What it runs                                                                                                                        | Fails when                                                                                                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ctrlyoke:made-commits`        | `git status --porcelain` and `git rev-parse --verify --quiet HEAD^{commit}`                                                         | `HEAD` is still the commit it was when the step started ([`CTRLYOKE_STEP_START_HEAD`](/workflows/variables#step-start-head)), no commit exists yet, or anything is uncommitted |
| `ctrlyoke:clean-tree`          | `git status --porcelain`                                                                                                            | anything is uncommitted                                                                                                                                                        |
| `ctrlyoke:no-git-operation`    | looks in the Git directory for `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `rebase-merge/`, and `rebase-apply/` | a merge, rebase, cherry-pick, revert, or `git am` is in progress                                                                                                               |
| `ctrlyoke:no-conflict-markers` | `git diff --check` against the commit the step started from (or the empty tree before the first commit)                             | it reports a leftover conflict marker; other whitespace errors are ignored                                                                                                     |

The dashboard shows what a check does under the script field wherever you edit
a condition that uses one. To read the code, see
[`GitConditionCheckers.ts`](https://github.com/FuzzyNova/ctrlyoke/blob/main/src/core/conditions/GitConditionCheckers.ts).

An unknown name is an error. Loading the workflow warns about it, and the
condition fails as an internal error when it runs.

## Condition output references

Retry templates can use `$endCondition:*` references:

- `$endCondition:stdout`
- `$endCondition:stderr`
- `$endCondition:exitCode`
- `$endCondition:actual`
- `$endCondition:expected`
- `$endCondition:compareSource`

`$preCondition:*` references use the same six fields and work in both the
step prompt and its retry prompt. `$endCondition:*` references are only
available in retry prompts because the end condition runs after the prompt.
