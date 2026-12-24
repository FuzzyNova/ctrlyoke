# Workflow properties panel

The **Workflow Properties** panel in the ctrlyoke dashboard edits the root-level
fields of the loaded workflow without opening its file. Each tab along the bottom
of the panel covers one group of fields: **Harness**, **Definitions**, **Validation**,
**MCP**, **Hooks**, and **Permissions**.

Everything here is the workflow-level value. A step can still override a field
from its own properties drawer, and fields you leave unset fall back to the
matching [`defaults.*` setting](/reference/settings#defaults). See
[How values are inherited](/reference/workflow-schema#how-values-are-inherited)
for the full order.

The control that opens this panel shows the workflow's harness icon, so you can
see the harness without opening the panel. On a narrow dashboard it is the
button at the right of the bottom bar, and the harness icon sits beside its
settings icon. Tapping it still opens or closes the panel. On a wide window, the
collapsed Workflow Properties bar shows the harness icon under its settings
icon. Hover over either one to read **Workflow Properties: Claude Code**, which
names the harness. The icon shows the harness the workflow
resolves to, including one it gets from your defaults. A pencil in the
[prompt editor's pickers](/guide/prompt-editor#quick-pickers) opens this panel
on the tab for that setting.

In the run view of a started [sub-workflow](/workflows/sub-workflow-steps#editing-running-settings),
the panel is editable too, and its changes apply to the steps that have not run
yet. The settings that lock once the sub-workflow starts show read-only with the
reason.

- **Set as Default** appears next to a field when its value differs from your
  default. Click it to write the current value to the matching `defaults.*`
  setting so new workflows start with it.
- **Reset all to defaults** (the circular-arrow button in the panel header)
  sets every field back to your current defaults.

## Harness

![Harness tab with the harness picker open, listing all six harnesses](/screenshots/harness-tab-with-dropdown-800x1600.png){.panel-shot}

The Harness tab chooses what runs each prompt and where it runs:

- **Harness** and **Model** — the AI CLI and model. See
  [Harnesses](/harnesses/) for what each one supports.
- **Reasoning Effort** — how hard the model reasons. It sits right after **Model**,
  because the levels it offers depend on the model. The workflow's picker shows
  the value the workflow runs at: its own, or your default for its harness.
  A step's picker also offers **Inherit**, which uses the workflow's value and
  names what that resolves to, such as **Inherit (Low)**. As with **Model**, a
  step on a different harness than the workflow's reads **Default (…)** instead
  and uses your default for its own harness, and changing a step's harness
  clears its effort. **None (harness default)** passes nothing, so the
  harness keeps its own setting. **No reasoning** asks the model not to reason,
  which is not the same as None. Below those come the levels the selected model
  offers. A model that reports its own default says so, as in **None (harness
  default: Low)**. A saved level that the selected model doesn't offer stays
  selected and is marked _not offered by this model_. Each harness maps the
  level to its own setting. See the **Reasoning effort** section of its
  [harness page](/harnesses/). Set each harness's default under **Model,
  Reasoning Effort & Extra Args Defaults** in Global Settings.
- **Execution Mode** — **Interactive** runs in a live terminal; **Headless** runs
  in the background with output in the dashboard.
- **Agent** and **Skills** — portable prompt attachments that work the same on
  every harness. See [Agents and skills](/workflows/agents-and-skills).
- **Additional Args** — extra CLI flags appended to the ones ctrlyoke manages,
  such as `--max-turns 10`. Use **Reasoning Effort**, not an effort flag, to set the
  reasoning level.
- **Session** — **Resume Session**, **Session ID**, and **Prior Context** control
  whether and how the harness session continues. See
  [Session management](/workflows/session-management) and
  [Prior output references](/workflows/context-files#prior-output-references).
- **Worktree** — run in your working checkout or in a Git worktree.

### Worktrees

A **Managed** worktree is a throw-away worktree and branch created for each run.
**Base** picks the Git ref it starts from, and **Setup** runs once after the
worktree is created (for example `npm ci`). **Keep directory** leaves the
worktree on disk after the run for review and undo, and **Merge** merges the
branch back into your working checkout after every run.

![Harness tab with a managed worktree, showing Base, Setup, Keep directory, and Merge](/screenshots/harness-tab-managed-worktree-800x1600.png){.panel-shot}

A **Named** worktree targets a persistent branch you own. Optionally set
**Directory** to keep one long-lived worktree directory; leave it empty to
derive the directory from the branch. The field suggests your existing linked
worktrees, and you can also type a new name (created as exactly that folder
under the worktree root) or a path. When a directory is set, its branch can
differ from the directory name and ctrlyoke switches to that branch when the
directory is clean. ctrlyoke creates a named worktree if needed but never
commits, merges, or removes it, which suits workflows you keep appending to.

![Harness tab with a named worktree on the bug-fix branch](/screenshots/harness-tab-named-worktree-800x1600.png){.panel-shot}

Field details: [`worktree`](/reference/workflow-schema#worktree).

### Worktree presets

The **Worktree presets** section is on the **Definitions** page, under
**Presets**. The **Worktree** field remains on Harness; its **Manage presets**
link opens this section.

The collapsed **Worktree presets** section lists the named worktrees this
workflow declares, managed or named, which a **Worktree** field can pick and
orchestrator agents can queue lanes into. Add, edit, rename and
delete them there. See
[editing a workflow's presets](/workflows/worktrees#editing-presets).

The section also lists the built-in and library presets from settings, each
with an **Include in this workflow** checkbox: check one to copy it into the
workflow, uncheck it to remove the copy (a reference to a removed preset shows
a warning). A preset that exists only in the workflow is labeled **Workflow
only** and offers **Save to library**, to the user or workspace library. A copy
that no longer matches its built-in or library entry shows **Differs from
built-in** (or **library**) with **Reset**, which you can undo. **Open
library** jumps to the **Worktree presets** card in settings. **Reset all to
defaults** replaces the presets with the ones your settings seed, keeping any
preset a reference still uses.

## Definitions

![Definitions tab with a planDocument variable and the collapsed condition, worktree, and step preset sections](/screenshots/definitions-tab-800x1600.png){.panel-shot}

**Variables** are workflow-level <code v-pre>{{name}}</code> values. Use **Bulk
edit** to paste several `name=value` lines at once. Session controls, including
**Prior Context**, are in Harness → **Session**. Prior Context injects earlier
step outputs into each prompt. Its detail dropdown sets `priorContextDetail`:
**Full** sends each step's complete record, and **Summary** sends a bounded
excerpt (the start of the prompt, the files changed, and the end of the reply).
Choosing **Previous N** shows a count field, and choosing **Custom** shows a
field for specific prompt numbers, such as `1,2,4-10`. Choosing **Completed run
output** shows a workflow field and an optional run number field; see
[Output from another workflow](/workflows/context-files#output-from-another-workflow)
and [Prior output references](/workflows/context-files#prior-output-references).

### Presets

Rows defined in the workflow show **Unused** when nothing refers to them.
Unchecking a referenced preset asks for confirmation. If a reference is left
undefined, choose the preset again in its picker to copy it back from the
library or built-ins.

Definitions groups the **Condition presets**, **Worktree presets**, and **Step
presets** catalogs under **Presets**. The condition catalog is documented in
[End conditions and pre-conditions](/workflows/end-conditions), worktree
presets in [Worktree presets](/workflows/worktrees#worktree-presets), and step
presets in [The Add step menu](/guide/dashboard#add-step-menu).

## Context {#context}

Session controls moved to the
[Harness page's Session group](#harness). Variables are now at the top of
[Definitions](#definitions).

## Validation

With nothing enabled, the Validation tab shows the **Pre-Condition**, **End
Condition** and **Quota Guard** toggles, plus the workflow's **Error Behavior**
and **Max Steps**.

![Validation tab with no pre-condition or end condition enabled](/screenshots/validation-tab-none-800x1600.png){.panel-shot}

Enable **End Condition** to run a script after each prompt and decide whether the
work passed. **Pass when** compares the script's exit code or output against an
expected value, and **On Pass** / **On Fail** decide what happens next.

![Validation tab with an npm test end condition that passes when stdout contains "passed"](/screenshots/validation-tab-end-condition-with-script-800x1600.png){.panel-shot}

When **On Fail** is **Retry**, the **Retry Prompt** tells the harness what went
wrong. Condition-output references such as `$endCondition:stdout` insert the
script's actual results.

![Validation tab retry settings with a retry prompt that references the end condition's output](/screenshots/validation-tab-end-condition-with-retry-800x1600.png){.panel-shot}

See [End conditions and pre-conditions](/workflows/end-conditions) for every
option.

Enable **Quota Guard** to pause between steps when a harness's quota window is
nearly full. Set the percentage that pauses the run, and check the harnesses to
move a step to instead, dragging them into the order they're tried in. See
[Usage guard](/workflows/usage-guard).

### Step presets

On Definitions, the collapsed **Step presets (N)** section is a catalog like
Condition presets and Worktree presets. **N** is how many presets the workflow
carries in its own `stepPresets` map. The rows list the built-in presets, your
library's and the workflow's own, each with a checkbox that is checked when the
workflow defines the preset. Check a built-in or library row to copy it into the
workflow, keeping its **Available to agents (MCP)** setting as written (a library
preset hidden from agents shows **Hidden from agents**); uncheck it to remove
the copy. Unchecking a preset referenced by a linked step asks for confirmation;
the row continues to show its reference count after removal. A row for a preset
only the workflow has has no checkbox: delete it
instead. Agents can queue only the checked presets that are available to agents;
the Add step menu offers every preset regardless. Create a preset with **Save as
Preset…** on a step; the section has no form for starting one from scratch.
**Open library** in the section header opens the step preset library in
Settings.

**Reset all to defaults** replaces the workflow's step presets with the ones your
settings seed (`defaults.stepPresets`), in the same change as the other
properties.

Each row shows the preset's type, description and the first line of its step.
Expand a workflow row to edit its description, params and **Available to agents
(MCP)** setting, to rename it or delete it, or press **Edit step** to open the
preset's step in the step editor (**Save** writes it back). Built-in and library
rows you haven't checked are read-only previews. **Save to library** copies a
workflow-only preset to your user or workspace library, one entry at a time; it
isn't offered for a built-in name, which the libraries reserve. A workflow preset
can reuse a built-in name, in which case it wins over the built-in in this
workflow. A row the workflow defines gets a warning when it is hidden from agents
and nothing refers to it. A collapsed section shows a warning icon after its
title; expand it to see the count and **Remove unused**, which removes those
rows in one step. Every change to the section is one write and one undo entry,
and it also updates the linked steps that haven't started: undo puts both back.
In an inline workflow the section edits that definition's own presets,
including a single-step one. Like the rest of the panel, the section is
read-only for an external workflow. See
[The Add step menu](/guide/dashboard#add-step-menu).

## MCP

![MCP tab: the built-in ctrlyoke server with 11 of 12 tools enabled (Remove step unticked), and the installed playwright server on and expanded](/screenshots/mcp-tab-800x1600.png){.panel-shot}

The MCP tab picks which MCP servers are attached to the harness. The built-in
**ctrlyoke** server lets the AI read workflow status and append steps (see
[Dynamic workflows](/workflows/dynamic-workflows)), and each of its tools can be switched
off individually. **Installed Servers** lists the servers registered with
ctrlyoke; **Manage MCP Servers** opens the MCP manager in Settings to add, edit,
or remove them. See [MCP servers](/workflows/mcp-servers).

A note under **Built-in** reads, for example, **Agents can use this workflow's
3 step, 2 condition, and 1 worktree preset.** It counts the workflow's own
presets that aren't marked `mcp: false`, and **Manage presets** opens the Presets
group on Definitions. When the ctrlyoke server is turned off, the note asks you
to turn it on so agents can use them.

Tool reference: [MCP tools](/reference/mcp-tools).

## Hooks

![Hooks tab with Session Start, Stop, and Error hooks that run node scripts](/screenshots/hooks-tab-800x1600.png){.panel-shot}

Hooks run your own commands on harness events such as **Session Start**,
**Stop**, and **Error**, alongside the hooks ctrlyoke uses for completion
detection. Each hook has a command, an optional timeout, and its own environment
variables. Supported events vary by harness; unsupported events are skipped.

Field details: [`hooks`](/reference/workflow-schema#execution-properties-hooks).

## Permissions

![Permissions tab in Custom mode with allowed and denied tool lists](/screenshots/permissions-tab-800x1600.png){.panel-shot}

Containment comes first, then approval:

- **Sandbox** — terminal write containment, independent of approval. Choose
  **Inherit**, **On**, **Off** or **None**; Inherit names the value it resolves
  to (Off by default). Off turns each harness's sandbox off, and None passes no
  sandbox flags so the harness's own settings decide. An error appears under
  the control when the harness can't sandbox. Steps can override the workflow
  value.
- **Sandbox mode** — how strict On is: **Workspace write** or **Read-only**.
  It appears when Sandbox resolves to On, a sandboxed step inherits its value,
  or the workflow has an authored mode.
  See [Sandboxing](/workflows/permissions#sandboxing).
- **Trusted External Roots** — directories outside the workspace this workflow's
  agents get. **Inherit** uses the folders agents get by default and shows how
  many there are. See
  [Per-workflow roots](/workflows/permissions#per-workflow-roots).
- **Secrets** — secret environment variables this workflow may use.
- **Tool Permission Mode** — how much the harness may do without asking. In
  **Custom** mode the harness gets the **Allowed Tools** and **Denied Tools**
  lists below it, and a denied tool always wins. How strictly each harness
  applies them differs; see [How each harness applies them](/workflows/permissions#how-each-harness-applies-them).

Not every harness enforces individual tool patterns. See
[Permissions](/workflows/permissions) for the modes, the pattern syntax and what
each harness enforces.
