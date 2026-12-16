# Templates

Templates are reusable workflow skeletons with fill-in-the-blank variables. ctrlyoke ships these built-in templates: Blank, Template Starter, Simple Feature, Parallel Research, Fix Tests, Full Feature Pipeline, Spec-Driven Loop, Large Spec Loop, Feature-Driven Loop, Bug Hunt Loop, and Bug Drain Loop. You can add your own templates under `.ctrlyoke/templates/` in the workspace or under `~/.ctrlyoke/templates/` for your user account. When you run **New Workflow from Template**, ctrlyoke prompts for each variable, substitutes the values, and creates a ready-to-run workflow.

Choose **Spec-Driven Loop** when you already have a spec or design document. **Feature-Driven Loop** starts from a description, writes an implementation plan to `.ctrlyoke/plans/plan.md`, then uses the same self-extending orchestration pattern.

Spec-Driven Loop asks for a `testCommand` (default `npm test`), which every queued step is told to pass and the review uses as its main gate, and a harness and model for each of two roles. The orchestrator runs the plan step and the review final step, which resumes the plan step's session, so both always use the same harness. Both run in interactive mode so you can watch and steer them. The implementer runs every step the orchestrator queues, each in a fresh headless session. The defaults are `opus` and `sonnet`, both on Claude Code, so the template works with only Claude Code installed. To use a different pairing, such as `gpt-6-luna` on Codex CLI for the implementer, pick it in the dialog and save it as the variable default.

Spec-Driven Loop also declares a `lane` [worktree preset](/workflows/sub-workflow-steps#agent-queued-lanes), so the orchestrator queues independent work as parallel lanes. Each lane runs in its own fresh worktree and branch, runs the test command and commits on its own, and merges back into the run's checkout when it finishes. A sequential step after the lanes resolves any merge conflict and tests the combined result. The `laneSetup` variable (default `npm ci`) is the command that prepares each new worktree, since a fresh worktree has no installed dependencies. A blank field uses the default; for no setup, set the preset's `setup` to `""` in the created workflow.

Feature-Driven Loop asks for the same `testCommand` and the same two harness and model pairs, with the same defaults. Its orchestrator also runs the step that writes the plan, interactively like the plan and review steps.

### Large Spec Loop {#large-spec-loop}

Choose **Large Spec Loop** for a spec too large to plan and review in one go. Spec-Driven Loop queues the whole spec up front and reviews it all in one session, so a big spec can leave that review facing 20 or more steps. Large Spec Loop works in rounds instead. It has no steps up front, only a final step, and every pass of that final step is a fresh headless session that:

1. reviews the round of steps queued before it, and fixes small problems itself;
2. updates the spec, keeping a `## Progress` section at its end with what has landed, a roadmap of the remaining rounds, and the decisions it made or needs from you;
3. queues only the next round, sized by how much one pass can review.

Only the orchestrator edits the spec, so the Progress section always reflects reviewed work. Because the plan lives in the spec rather than in a session, you can stop the workflow and run it again later: the next run's first pass picks up from the Progress section. When the roadmap is empty, the orchestrator checks the whole spec against the code before it ends the workflow by queueing nothing. It also queues nothing when every remaining piece of work needs a decision from you; answer under **Decisions** in the spec and run the workflow again.

The orchestrator decides how big each round is. It aims for about 4 to 6 steps, fewer when they are large and more when they are small. Each pass runs headless, so it needs no attention, but you can still follow its output and use [Send Steer Message](/workflows/error-handling#steer) to redirect it while it plans.

It asks for the same `testCommand` and harness and model pairs as Spec-Driven Loop, with the same defaults, but uses the test command differently: each pass runs it once for the whole round it reviews, and the queued steps run only the tests that cover what they changed. That keeps a round from running the full suite once per step. A step that sees an unrelated test fail checks whether an earlier step broke it and reports it rather than chasing it, and the next pass finds which commit caused the failure. Its spec must be a Markdown or text file, because the orchestrator writes the Progress section into it. The workflow it creates turns on the [usage guard](/workflows/usage-guard) at 95%, so a pass waits instead of starting on a harness whose quota window is nearly full; edit `usageGuard` in the file to change the threshold or remove it.

Full Feature Pipeline asks for a harness and model for its two review steps, which give a second opinion on the plan and on the implementation. The default is `gpt-6.1-sol` on Codex CLI. Pick a different harness from the one that runs the rest of the workflow, so the reviewer is not the model that wrote the work.

### Loops commit every step {#loops-commit-every-step}

Spec-Driven Loop, Large Spec Loop, Feature-Driven Loop, Bug Hunt Loop, and Bug Drain Loop need a git repository, because each step commits its own work. The commits are how a review sees what each step did, and how you roll back a step that went wrong.

- **Before it starts**, the loop uses the built-in `clean-tree` [condition preset](/workflows/end-conditions#condition-presets) as a pre-condition. It stops the workflow if the working tree isn't clean, or if the folder isn't a git repository. Commit or stash your own changes first, or run `git init` to start a repository. Large Spec Loop and the bug loops repeat this check at the start of every pass.
- **After each planning, review, or bug-hunting step**, an [end condition](/workflows/end-conditions) checks `git status --porcelain`. If anything is uncommitted, ctrlyoke resumes that step's session and asks it to finish and commit. After two failed retries, the workflow stops.
- **After each step the loop queues for itself**, the same check runs when the orchestrator attaches it. Each loop declares the built-in `committed`, `made-commits`, and `clean-tree` [condition presets](/workflows/end-conditions#condition-presets). The orchestrator attaches `made-commits` to every queued step that runs on its own and must change code, such as an implementation or fix step, because it fails a step that changed nothing. It attaches `committed`, which only requires a clean tree, to a step that may legitimately change nothing, such as a review or planning step. It leaves the check off steps it queues to run in parallel in the run's checkout, because those steps share one working tree: one would fail the check on the other's unfinished edits. Steps in such a group still commit their own files, and the step after the group or the next review catches anything they left behind. Spec-Driven Loop's parallel lanes each have a worktree of their own, so the orchestrator attaches `made-commits` to every lane.

The test command is not part of the end condition. Agents usually run it themselves, so gating on it as well would run the suite twice per step. To run a loop without git, create a [custom template](#custom-templates) from it with **New template...** and remove its `endCondition`, `preCondition`, and `conditions`.

## Create a workflow from a template {#create-from-template}

Open the **Create Workflow from Template** dialog in any of these ways:

- the arrow beside **New** in the dashboard header, then **New From Template...**;
- **Create from Template** in the steps panel of an empty workflow;
- the **ctrlyoke: New Workflow from Template** command (`Ctrl+Shift+N`, or
  `Cmd+Shift+N` on macOS) in the dashboard.

![The Create Workflow from Template dialog with Full Feature Pipeline selected and Set as Default beside the Template label. Under its description, the Variables form has featureDescription in a multi-line box, planDocument ".ctrlyoke/plans/plan.md", reviewHarness (Codex) and reviewModel (GPT-6.1-Sol) side by side in one box, testCommand changed to "npm run test:unit" with Save as Default beside its label, and formatCommand "npm run format", each with helper text. Workflow Name is "notes-tags", and the footer has Cancel, Create and Create & Run](/screenshots/template-modal-full-feature-1344x1904.png)

1. Pick a template under **Template**. The list groups templates under
   **Built-in**, **Custom (Workspace)** and **Custom (User)**. It starts on your
   default template.
2. Read the description under the picker, then fill in the **Variables**. Each
   field's helper text comes from the template, and fields with a `default`
   start filled in. Required fields have a `*`; **Create** stays disabled
   until each has a non-blank value. The control depends on the variable's type:

   | Type                   | Control                                                                                                                                                                                  |
   | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | text                   | A single-line box, or a resizable multi-line box with `multiline: true`.                                                                                                                 |
   | file, directory        | A box with a **Browse…** button. In VS Code it opens your system's file or folder picker. In the [browser dashboard](/guide/remote-dashboard) it opens a file browser for the workspace. |
   | select                 | A dropdown of the template's `options`.                                                                                                                                                  |
   | harness                | The harness picker, showing which harnesses are installed.                                                                                                                               |
   | model (with a harness) | A model picker beside its harness, listing that harness's models.                                                                                                                        |

3. Enter a **Workflow Name**. It is required, and some characters aren't
   allowed in it.
4. Click **Create** to open the new workflow without running it, or **Create &
   Run** to start it right away. `Enter` in a single-line field creates the
   workflow, and `Ctrl+Enter` in any text field creates and runs it.

**Set as Default**, at the right of the **Template** label, makes the selected
template the one the dialog starts on next time. It saves [`general.defaultTemplate`](/reference/settings#general-defaulttemplate)
at the scope chosen by the dialog's User/Workspace toggle. When the selected
template is already the default, it reads **Default template** instead,
with the scope it comes from when it is a saved setting. See
[Defaults and blank fields](#defaults-and-blank-fields).

**New template...** under the picker creates a custom template from the
selected one. See [Custom templates](#custom-templates).

## Saved variable values {#saved-variable-values}

Open **Settings → Templates** to choose the default template and save variable values for any
built-in or custom template. The drawer's **User** scope stores values for your own use across
workspaces; **Workspace** stores values with the project. When both scopes save the same
variable, the Workspace value wins in that workspace. Linked harness and model values are saved together.

Each saved value is used to pre-fill the matching field in **New Workflow**. Choose **Add
template** and **Add value** to add a value from Settings, or pin a value while creating a
workflow. Choosing a variable in **Add value** saves it straight away with the template's
default, which you can then edit. Blank text clears a saved value. **Clear all** removes every saved value for that
template at the selected scope, returning fields to the other scope or the variable default
authored by the template. Missing templates and variables that have since been removed remain
visible until cleared, so stale settings can be cleaned up.

## Bug Hunt Loop and Bug Drain Loop {#bug-loops}

Both templates are [dynamic workflow](/workflows/dynamic-workflows) loops that keep bug reports as Markdown files in your repo, one file per bug, rather than in an issue tracker. They have no steps up front. Their final step reviews the fixes that landed since its previous pass, then appends new fix steps; the loop ends on the first pass that appends nothing.

| Template       | Each pass                                                                                                                                       | Ends when                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Bug Hunt Loop  | Finds and files at least two new bugs, then queues fixes for the ones it is confident about                                                     | A pass finds nothing, you stop it, or the step limit                |
| Bug Drain Loop | Files any bugs it finds while reviewing fixes, then queues fixes for every report in the backlog directory, except ones that need your decision | The backlog is empty, or holds only reports that need your decision |

Both ask for the same directories, so the hunt can fill a backlog that the drain later clears:

- **`bugBacklogDir`** (default `bugs/backlog`): where open bug reports are filed.
- **`bugImplementedDir`** (default `bugs/implemented`): where a fix step moves its report once the bug is fixed.

Put a README or template in the backlog directory, or the directory above it, that describes your bug report format. Both loops follow it when they file a bug, so every report has the same sections. Without one, they write a title, severity, reproduction steps, expected and actual behavior, evidence, and a suggested fix.

Both templates also ask for `testCommand`, your full test suite. Each pass runs it once to review the last round of fixes, and the fix steps run only the tests that cover what they changed, as in Large Spec Loop. They also ask for a harness and model for each of two roles: the final step that reviews and queues, and the fix steps. Give the final step your most capable model; a cheaper model is usually enough for the fix steps, because each one gets a self-contained description of its fix. The defaults are `opus` on Claude Code for the final step and `gpt-6-luna` on Codex CLI for the fixes. Each model picker sits beside its harness and lists that harness's models; changing the harness switches the model to that harness's default model. Bug Hunt Loop has no natural end, so set `maxSteps` on the workflow or the `queue.maxSteps` setting if you want to cap how much it runs. Bug Hunt Loop also turns on the [usage guard](/workflows/usage-guard) at 95%, as Large Spec Loop does, so a run waits for a full quota window to reset rather than failing partway through.

## Variables in the body

A variable is a `{placeholder}` token in a prompt (or any string field). The token form sets its default input type:

| Token in the body | Input type | UI                              |
| ----------------- | ---------- | ------------------------------- |
| `{name}`          | text       | single-line input               |
| `{text:name}`     | text       | single-line input (explicit)    |
| `{file:name}`     | file       | input with a **Browse…** button |

Variable names must start with a lowercase letter and contain only letters and digits. Condition output references (`$preCondition:<field>` and `$endCondition:<field>`) are runtime values and never treated as template variables. `$preCondition:*` works in step and retry prompts; `$endCondition:*` is only available in retry prompts.

The `{file:…}` / `{text:…}` inline prefixes only cover those two types. For a `directory`, `select`, `harness`, or `model` variable, write a plain `{name}` token in the body and declare its type in `_templateMeta` (below).

Put a file variable in prompt text as `@{file:name}`. Keep the `@` outside the braces so the substituted value becomes a normal file reference.

Placeholders are allowed in fields that normally accept only fixed values, such as `harness: "{harness}"`, but only in a file that has a `_templateMeta` block. Quote such values in YAML.

## Enriching variables with `_templateMeta`

A top-level `_templateMeta` block names the template, describes it, and adds UI metadata to the variables extracted from the body. It is stripped from the generated workflow — it exists only for authoring.

By default, variables with a `default` use it when left unchanged or cleared. Set `allowEmpty: true` to preserve a blank value as an empty string; this option cannot be combined with `required`.

```yaml
_templateMeta:
  name: Full Feature
  description: "Plan → Implement → Review → Docs → Commit"
  variables:
    featureDescription:
      type: text
      multiline: true
      description: What to build — describe the feature or change.
    planDocument:
      type: text
      default: docs/plan.md
      description: Path where the plan is written and referenced by later steps.

steps:
  - name: plan
    prompt: |
      {featureDescription}

      Write the implementation plan to {planDocument}.
  - name: implement
    prompt: Implement the feature per @{planDocument}.
```

### Variable metadata fields

| Field              | Applies to      | Effect                                                                                                                 |
| ------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `type`             | any             | `text` (default), `file`, `directory`, `select`, `harness`, or `model`.                                                |
| `harness`          | model           | Name of the `harness` variable whose models this variable offers. Required for `model`.                                |
| `options`          | select          | The dropdown choices (e.g. `[debug, info, warn]`). The first option is used as the default unless `default` is set.    |
| `default`          | any             | Pre-fills the input; substituted when the field is left blank.                                                         |
| `description`      | any             | Helper text shown under the input.                                                                                     |
| `multiline`        | text            | Renders a resizable textarea instead of a single-line input.                                                           |
| `required`         | any             | Requires a non-blank value before a workflow can be created. A default pre-fills the required field.                   |
| `fileFilter`       | file            | Glob patterns for the file picker (e.g. `["**/*.md"]`).                                                                |
| `autoFillFilename` | file, directory | Seeds the new workflow's filename from the picked file/folder basename. Only the first variable that declares it wins. |

Input controls by type: **text** → single-line input (or textarea with `multiline`); **file** → input + Browse (file picker); **directory** → input + Browse (folder picker); **select** → dropdown of `options`; **harness** → the harness picker (no `options` needed; defaults to `claude-cli` when no `default` is set); **model** → a model picker on the same row as its harness, listing that harness's models. Changing the harness switches the model to that harness's default model, and a model with no `default` starts on it too.

Pair a model with its harness so a template can run each role on its own harness and model:

```yaml
_templateMeta:
  variables:
    reviewHarness:
      type: harness
      default: codex-cli
    reviewModel:
      type: model
      harness: reviewHarness
```

Use both in the body, for example `harness: "{reviewHarness}"` and `model: "{reviewModel}"` on the step they configure.

```yaml
_templateMeta:
  variables:
    logLevel:
      type: select
      options: [debug, info, warn, error]
      default: info
    outputDir:
      type: directory
      description: Where generated artifacts should be written.
```

List built-in condition preset names in `_templateMeta.conditions`, for example `conditions: [committed]`, to copy them into the created workflow. A preset in the template’s own `conditions` map takes precedence; an unknown built-in name fails instantiation. The copied preset can be edited in the workflow.

List built-in step preset names in `_templateMeta.stepPresets`, for example `stepPresets: [fix-tests]`, to copy them into the created workflow. A preset in the template's own `stepPresets` map takes precedence; an unknown built-in name fails instantiation. The copied preset can be edited in the workflow.

A template's steps may be [linked step preset references](/workflows/end-conditions#linked-steps). They resolve against the template's own `stepPresets`, including built-ins copied by `_templateMeta.stepPresets`. Template variables in a reference's `params` values are substituted at instantiation.

A key under `_templateMeta.variables` only takes effect if a matching `{token}` exists in the body — the meta block enriches extracted variables, it does not create them.

Fields declared in `_templateMeta.variables` appear first in declaration order; undeclared fields follow in the order their tokens first appear in the body. This custom template uses a required
multi-line text variable, a directory, a select, and a harness with its model:

```yaml
_templateMeta:
  name: Bug Fix
  description: "Fix → Review on a second harness"
  variables:
    bugReport:
      type: text
      multiline: true
      required: true
      description: What is broken, and how to reproduce it.
    area:
      type: directory
      description: Where the bug probably lives.
    severity:
      type: select
      options: [low, medium, high]
    reviewHarness:
      type: harness
      default: codex-cli
    reviewModel:
      type: model
      harness: reviewHarness

steps:
  - name: fix
    prompt: |
      Fix this {severity}-severity bug in @{area}:
      {bugReport}
  - name: review
    harness: "{reviewHarness}"
    model: "{reviewModel}"
    prompt: Review the fix in $previous and run the tests.
```

![The Create Workflow from Template dialog for the Bug Fix template: a required bugReport box marked with an asterisk, an area directory field with Browse…, a severity dropdown set to medium, and reviewHarness (Codex) beside reviewModel (GPT-6-Luna)](/screenshots/template-modal-variable-types-1344x1528.png)

## Defaults and blank fields

If a variable declares a `default`, that value is pre-filled in the UI and used when the field is left empty. A `select` variable without a default starts on its first option. Blank optional fields become empty text in the generated workflow. Required fields must be filled before creation: the dialog blocks creation, and the API rejects a missing or blank value. A required field with a `default` is pre-filled.

For optional file variables, avoid writing the placeholder with an `@` prefix. When the field is blank, the placeholder becomes empty text and leaves a bare `@` in the prompt.

You can save a field's current value as a **variable default** from the template picker. Once you change a field, **Save as default** appears at the right of its label. The User/Workspace toggle in the title bar selects where **Save as default** writes; it also selects where **Set as Default** writes the default template setting. The toggle starts on Workspace until a save succeeds, then remembers the scope of the last successful save. With no workspace open, it stays on User.

Saved values override the value declared in the template. Workspace values take precedence over User values, which take precedence over the template's authored value. This is resolved per variable, so a template can use some values saved in Workspace and others saved in User. A **Saved (User)** or **Saved (Workspace)** marker shows the source, and **Clear saved value** removes the value from that scope so the next value in the precedence order applies. A saved value is kept even when it equals the template's current value, so it still applies if a later version of the template changes its default.

A harness and its linked model fields are one unit: they are saved, marked, and cleared together, and resolve from the same scope. The picker draws a box around them, with their shared save or clear action in the box's top edge. Multiline text fields cannot be saved as variable defaults.

## Custom templates {#custom-templates}

Custom templates are `*.ctrlyoke.yaml`, `*.ctrlyoke.yml`, or `*.ctrlyoke.json` files in `.ctrlyoke/templates/` (workspace) or `~/.ctrlyoke/templates/` (user). They use the same `_templateMeta` schema as the built-ins. A file name must be unique within its location, regardless of format.

There are two ways to create one:

- In the template picker, click **New template...**, or run the **Create New Custom Template** command, which opens the same form. Choose a name, a location (workspace or user), and a format (YAML or JSON). ctrlyoke copies the currently selected template as the starting point, carrying any saved variable values into the copy as its authored defaults. Select **Template Starter** first to get an example of every variable type.
- In the Save Workflow dialog, turn on **Save as Template**. This saves the workflow's current values as-is; edit the file afterward to replace fixed values with `{placeholder}` variables.

## Community templates {#community-templates}

Templates shared by other ctrlyoke users live in the public
[ctrlyoke-templates](https://github.com/FuzzyNova/ctrlyoke-templates) library. Every template
in it is reviewed in a pull request and checked against the workflow schema before it is
listed.

### Installing a community template {#install-community-template}

Open **Settings → Templates**. The **Community templates** column sits beside **Defaults** on a
wide screen and below it on a narrow one. Choose **Browse community templates** to list the
library, which you can then filter by name, author, or tag. **View source** opens a template's
file on GitHub, and **Report** opens an issue form in the library for a template that is
broken, misleading or unsafe.

**Install to User** or **Install to Workspace** copies the template into the scope shown in the
drawer's title bar: **User** installs to `~/.ctrlyoke/templates/`, **Workspace** to
`.ctrlyoke/templates/`. Hover the button to see the file it will write. ctrlyoke checks
the downloaded file against the workflow schema before writing it, and never replaces a
template you already have with the same name. An installed template is an ordinary custom
template: it appears in **New Workflow** and in **Defaults** straight away, and **Set
defaults** on its row opens its saved-values card. Editing your copy does not change the
library, and a later change to the library does not change your copy.

If a custom template already uses the library entry's name, the row says **Name taken** and
does not offer install, defaults, or uninstall actions. This protects templates you authored
yourself; rename or remove that template in the template manager before installing the library
copy.

A **User** or **Workspace** badge beside a template's name shows each scope it is installed in,
so a template installed in both shows both.

### Uninstalling a community template {#uninstall-community-template}

When a template is installed in the scope shown in the title bar, its button reads **Uninstall
from User** or **Uninstall from Workspace**. It removes only that scope's copy; switch scopes to
remove the other. ctrlyoke asks first, because uninstalling deletes the file and any changes you
made to it. Workflows already created from the template are not affected.
Copies installed by older ctrlyoke releases are recognised when their contents still match the
current library template, then marked so they can be managed here. Edited copies and copies that
cannot be checked because the library is unavailable are left untouched and can be removed from
the template manager.

Saved values are kept unless you tick **Also clear its saved values** in that dialog, which
appears when the template has any. Kept values come back if you install the template again.
Until then, **Defaults** shows the template's card as **(template not found)**, where **Clear
all** removes them.

::: warning Review before you run
Community templates are written by third parties. A template can run shell commands in
condition scripts and script steps, and can ask an AI harness to change your files. Read a
template's source before you run a workflow made from it.
:::

Nothing is downloaded until you choose **Browse community templates**. The list then comes from
`cdn.jsdelivr.net`, stays loaded until you reload the window, and **Refresh** downloads it
again. Changes merged into the library can take up to about 12 hours
to appear.

### Sharing a template {#share-community-template}

To share a template, open a pull request against
[FuzzyNova/ctrlyoke-templates](https://github.com/FuzzyNova/ctrlyoke-templates) that adds one
file, `templates/<template-name>.ctrlyoke.yaml`. The library's
contributing guide describes the checks it must pass. Templates in the library are licensed
under MIT-0, so anyone may copy and adapt them without attribution.

Two optional `_templateMeta` fields describe a shared template in the gallery:

```yaml
_templateMeta:
  name: Review Branch
  description: Review the current branch against its base and fix what the review finds.
  author: your-github-handle
  tags: [review, git]
steps:
  - prompt: Review ~diff and fix any problems you find.
```

`author` is free text that ctrlyoke does not verify. `tags` are short keywords for filtering.
