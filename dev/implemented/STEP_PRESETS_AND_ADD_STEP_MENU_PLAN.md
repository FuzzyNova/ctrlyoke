# Step presets and the Add step menu

**Status:** complete (planned 2026-12-06, finished 2026-12-07; see `## Progress`). Follows
`dev/implemented/CONDITION_PRESETS_UX_PLAN.md` and builds on the shared catalog
pieces that `dev/implemented/WORKTREE_PRESETS_UX_PLAN.md` extracted
(`components/shared/PresetCatalogEditor.tsx`, `PresetRowControls.tsx`). Two connected
features:

- **Step presets.** Saved steps of any type ("Fix tests", "Lint and commit",
  "Merge branch X and fix conflicts") that an author can drop into a queue in
  one or two taps, and that an orchestrator agent can queue through
  `append_step`.
- **An Add step menu** in the steps panel header. It is the entry point for
  presets, and also the missing obvious way to add a step without running it.

## Problem

- **Adding a step without running it is hard to discover.** The only way is to
  write the step in `StepEditor` and press **Queue** (the `+` button in
  `EditorFooter`). **Send** runs the step at once, and it is the button a new
  user reaches for. The empty steps panel offers only **Create from Template**,
  a pointer to the `ctrlyoke-tech-support` agent and the docs link. Nothing
  says how to add a single step.
- **There is no way to reuse a single step.** Favorite workflows come close: a
  sub-workflow step can **Copy from existing…** a favorite lineage into an
  inline definition. That gives you a whole child workflow, though, with its own
  run, output nesting and settings. Most of the time the author wants one prompt
  step in the current queue.
- **Agents can queue only what the author spelled out.** `append_step` accepts
  a prompt the agent writes, or a script step from an `any` condition preset.
  An author can't say "here are the five steps I trust you to queue, use them
  by name".
- **The header's step counter takes the space** where an Add control belongs,
  and it has room for just one number.

## Today's state (verified 2026-12-06)

- **Steps panel header** (`WorkflowStepsPanel.tsx`, around line 1780): a 30 px
  row that collapses the panel when clicked (not in mobile mode, where
  `onRequestClose` makes the panel a full-screen overlay). It shows the chevron,
  the `list-ordered` icon, "STEPS", a spacer, `StepCounter` (`narrow` from
  `isHeaderNarrow`) and, on mobile, `ExitButton`. Any control added here must
  stop click propagation or it will collapse the panel.
- **`StepCounter`** (`components/steps/StepCounter.tsx`) already counts every
  `STEP_STATUS` per step, but it shows only "N selected", "Completed N of M"
  (or `N/M`) or "N steps". The other counts appear only in its tooltip.
- **Empty state:** the same file, `steps.length === 0`. Create from Template is
  hidden for an inline projection.
- **Background context menu:** `usePasteToEndContextMenu` (right-click or long
  press on blank list space) has one item, Paste Step, which inserts at the end
  through `MESSAGE_TYPES.INSERT_WORKFLOW_STEP` (`afterIndex`, `step`).
  `useStepContextMenu` has Paste Step (after the step), Copy items, Reply,
  Move, grouping and Delete. Neither can create a step.
- **The draft:** `editorStore.selectionTarget` is `NEW_PROMPT` (the draft), a
  `QUEUE` index, or `FINAL_STEP`. `executePrompt` in `StepEditor` posts
  `EXECUTE_PROMPT` with an `ACTION_TYPES` action (`queue` appends without
  running). It returns early on empty text.
- **Empty steps:** the schema already accepts an empty `prompt` and an empty
  `script` (neither has `minLength`). Only the loader rejects them
  (`PromptFileParser`, "Empty prompt text" and "Empty script command", around
  line 2417). `RunContinuationService` also refuses to save an edit that empties
  a prompt ("A prompt step must keep a non-empty prompt",
  `assertStepHasRequiredContent`). An inline workflow with no steps already
  loads, with a warning (`WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW`,
  "the inline workflow has no steps yet, so this workflow cannot run until one
  is added", `emptyInlineWorkflowWarnings`, around line 2560), **but only in a
  working file** (a draft or run file under run storage:
  `allowEmptyDefinitions`/`allowEmptyInlineWorkflows`). Authored loads,
  `ctrlyoke validate` and launch refuse it; launch parses with
  `refuseEmptyInlineWorkflows: true` (`WorkflowInstance`). That is the model
  for decision 7.
- **Dashboard edits only touch working files.** `INSERT_WORKFLOW_STEP` goes
  through `WorkflowOrchestrator.insertWorkflowStepAfterIndex`, which dispatches
  to the lineage draft, a run file (`WorkingFileManager.insertStepAtRun`) or an
  inline projection queue. The inline branch hard-codes the undo label
  "Clipboard paste", and both non-draft branches pass the step through
  `sanitizeClipboardWorkflowStep`.
- **Step types:** `StepTypePicker` lists prompt, script and workflow
  (`STEP_TYPES`) through a `DropdownPortal` + `CustomSelect` sharing
  `footerOpenPicker`. Switching type goes through `resetStepKindFields(kind)` in
  `editorStore.ts`. That resets the kind fields but keeps `promptText`.
- **Menus with drill-down:** `ContextMenu` already supports `submenu` entries.
  It drills in place (a stack of open submenus, re-measured and clamped to the
  viewport on every drill), so it works on a phone without fly-outs.
  `CustomSelect` has no group headers.
- **Script steps from presets already exist.** A script step may be
  `{ type: script, use: <any condition preset>, params? }`, and `append_step`
  queues one (`MCP_APPEND_QUEUE_ITEM_FLAT_SCHEMA` in
  `src/utils/McpToolDefinitions.ts`). A script step preset therefore sits on
  top of that mechanism rather than replacing it.
- **MCP lanes:** a prompt item's `worktree: { use }` wraps it as an inline
  single-step workflow (`wrapPromptStepAsLane`). Agents can't append a
  `type: workflow` step any other way.
- **Template placeholders:** `TemplateManager.extractVariables` and
  `replaceVariables` handle `{name}`, `{file:name}` and `{text:name}`.
  `replaceVariables` replaces only the names it is given values for, and quotes
  a value that follows `@`. Field metadata is `$defs/templateVariableMetadata`
  (text, file, directory, select, multiline, default, description).
- **Favorites** are lineages (`isFavorite` on the workflow list payload). A
  favorite may be a draft with no file. `INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE`
  copies a lineage into an inline definition (`InlineCopyService`).
- **Shared preset pieces:** the conditions work built `PresetRowControls`,
  `ConditionSourceSelect`, `PresetReferenceSummary`, the per-scope settings
  writes (`conditionPresetsByScope`) and "Save to library" with a User/Workspace
  choice. The worktree plan (now implemented) extracted `PresetCatalogEditor`
  and generalized the row, usage and settings-default helpers.
- **Schema versions:** `main` is at workflow v2 and settings v3, and neither has
  been released (v0.10.0 shipped workflow v1 and settings v2). Per "Changing the
  schemas" in `CONTRIBUTING.md`, changes here are made in place in v2/v3. They
  are all additive (widening), so they need no bump and no new migration.

## Decisions

1. **A step preset is a whole step, copied in when it's used.** Inserting a
   preset (from the menu or from MCP) writes an ordinary step into the queue.
   The step doesn't refer back to the preset, and editing the preset later
   doesn't change steps already added.

   This deliberately differs from conditions, where a step holds a
   `{ use }` reference:
   - A gate is reused across many steps of one workflow, and fixing it once
     should fix all of them. A preset step is usually a one-off ("now fix the
     tests"), and the author often tweaks it after adding it.
   - A reference would put a resolution step in front of every reader of a
     step's prompt (expansion, token counts, history labels, dry run, reply to
     step, MCP status, CLI JSON). Script references already took most of a
     stage to thread through; prompt text has many more readers.
   - A workflow file stays self-contained, and every existing tool understands
     it, without a preset resolver.

   Authors who do want one gate shared across steps keep using condition
   presets. A step preset can carry those (decision 6).

2. **Presets cover all three step types.** A preset has a `step` of type
   prompt, script or workflow, plus preset metadata:

   ```yaml
   fix-tests:
     description: Run the test suite and fix every failure
     step:
       name: Fix tests
       prompt: Run the project's tests, fix every failure, and commit the fix.
   merge-branch:
     description: Merge a branch in and resolve conflicts
     params:
       branch: { description: Branch to merge, default: main }
     step:
       name: Merge {branch}
       prompt: Merge {branch} into the current branch and resolve every conflict...
   ```

   - `step` is a queue step as the schema already defines it
     (`$defs/workflowStep`), so a preset can set anything a step can:
     harness, model, agent, skills, conditions, color, `enabled`.
   - `description` is shown in the menu and in `workflow_status`.
   - `params` declares placeholders (see decision 3).
   - `mcp: false` hides the preset from agents (decision 9). The default is
     `true`.

   Keeping the step under `step` instead of flattening it means the step
   definition is used unchanged, and preset metadata can never collide with a
   step field (`name` is both a step field and an obvious preset field).

3. **Params are declared placeholders, filled in when the preset is
   inserted.**
   - A param is written `{name}` in the step's text fields, using the template
     placeholder syntax and `TemplateManager.replaceVariables` (including its
     quoting after `@`). Its metadata is a subset of
     `$defs/templateVariableMetadata`: `type` text, file, directory or select,
     plus `description`, `default`, `options` and `multiline`.
   - **Only declared names are substituted.** Templates extract every `{word}`,
     but a prompt can legitimately contain `{foo}` in code, so an undeclared
     placeholder stays as written.
   - **Prompt presets:** values are substituted into the prompt text and the
     step `name`.
   - **Script presets:** values never go into the script text. They become
     `env` entries, as condition preset `params` do, so a value can't inject
     shell syntax. From MCP they are also listed in `mcpLiteralEnvKeys`, so
     they skip `{{var}}` substitution. For a script step that is itself a
     condition preset reference (`use`), the values go into the reference's
     `params` instead, which that preset already turns into `env`.
   - **Workflow presets** have no params in this plan.
   - `{{var}}` workflow variables are untouched by insertion. They are
     substituted at run time like any authored step's.
   - A param with no `default` is required. Insertion with a missing required
     value is rejected, from the UI (the form won't submit) and from MCP (an
     error listing the params).

4. **Presets live in three places.** Each preset is identified by its name
   (`^[A-Za-z][A-Za-z0-9_-]*$`, the condition preset pattern).
   - **Built-ins**, defined once in code (`src/types/BuiltInStepPresets.ts`)
     and read-only. They start with `fix-tests`, `lint-and-commit` and
     `merge-branch` (param `branch`). Each has generic text that names no
     project command; the prompts say "the project's tests" and "the project's
     linter", as the built-in `committed` retry prompt does. Their names are
     reserved in the library.
   - **The settings library** (`stepPresets`), at user or workspace scope. It
     is edited per scope, like `conditionPresets`.
   - **The workflow's own map** (`stepPresets` at the workflow root, or at a
     multi-step inline definition's root). This is for presets that belong
     with a workflow: a template's orchestrator presets, or one-off presets the
     author wants agents to use for this workflow only. A template can copy
     built-ins in with `_templateMeta.stepPresets: [name]`. An authored preset
     of the same name wins, and an unknown name fails instantiation, sharing
     `effectiveTemplateConditions`' logic.

   **Lookup order:** workflow map, then workspace library, then user library,
   then built-ins. The first name found wins; the others are hidden in the
   menu, never merged. Because presets are copied (decision 1), nothing is ever
   seeded into a workflow and there is no "differs from library" badge or
   reset. Those exist for conditions because a workflow's copy keeps being
   used.

5. **The Add step menu.** A new control in the steps panel header, in the
   space `StepCounter` frees up (decision 11). It is a `+` icon with a chevron,
   styled like the `StepTypePicker` trigger (`cy-mode-switch-trigger`). A wide
   header also shows the label "Add".

   **Structure: a drill-down menu, built on `ContextMenu`'s `submenu` support,
   not a flat grouped list.** Top level:

   | Row                   | Action                                |
   | --------------------- | ------------------------------------- |
   | New prompt step       | decision 7                            |
   | New script step       | decision 7                            |
   | New sub-workflow step | decision 7                            |
   | ── divider ──         |                                       |
   | Prompt presets ›      | drills in (only if any exist)         |
   | Script presets ›      | drills in (only if any exist)         |
   | Workflow presets ›    | drills in (presets and favorites)     |
   | ── divider ──         |                                       |
   | Manage presets…       | opens the settings page (decision 10) |

   Why this shape:
   - The most common action, a blank step of a given type, takes one tap.
   - A preset takes two taps, and each list stays short.
   - A flat list with group headers would put every preset and every favorite
     on one screen. On an iPhone, the "New sub-workflow" row would end up
     several screens below the prompt presets.
   - `ContextMenu` drills in place, clamps to the viewport and has keyboard
     navigation, so it needs no new primitive. `CustomSelect` would need group
     headers added.

   A submenu row shows the preset's name, with its `description` as secondary
   text. Prompt presets show their harness and model if they set them.

   - **Script presets ›** lists script-type step presets first. Under a
     "Condition presets" heading it then lists every `usedAs: any` condition
     preset: the workflow's own, then the settings library's (built-ins
     included) that the workflow doesn't declare. Choosing one inserts
     `{ type: script, use: <name> }`, a reference, exactly as the step editor's
     Source select would; a library preset is copied into the workflow's
     `conditions` in the same write (see Progress, cleanup pass 3).
   - **Workflow presets ›** lists workflow-type step presets, then "Favorite
     workflows". Choosing a favorite that has a file inserts a sub-workflow
     step referencing that file. Choosing a draft-only favorite, which has no
     file, inlines a copy through `InlineCopyService` (`LINEAGE`). The editor's
     existing **Inline a copy** converts a file reference later.
   - Disabled states and reasons match Paste Step: externally managed,
     read-only lineage, cancelling (see Progress, Decisions, on the history
     view). In an inline projection the step goes into the inline definition,
     as paste does.

   **The same menu model is used in three places**, built once by
   `buildAddStepMenuItems({ afterIndex })`:
   - the header button, which adds at the end of the queue;
   - the blank-area context menu (`usePasteToEndContextMenu`), as an
     **Add step ›** submenu beside Paste Step, also adding at the end;
   - the step context menu (`useStepContextMenu`), as **Insert step after ›**
     next to Paste Step.

6. **Inserting a preset** writes one step through `INSERT_WORKFLOW_STEP`, as an
   undoable workflow mutation. It never runs anything, even if the workflow is
   running: the step simply waits in the queue.
   - A preset with params first opens a small **Add "merge-branch"** form. It
     is a modal on desktop and a bottom sheet on mobile, and reuses the
     template dialog's variable controls. A preset without params is inserted
     at once.
   - The new step is selected, so it opens in the editor with **Save**, not
     **Send**, as its action. It is not focused.
   - **Condition and script references inside a preset are carried along.**
     When a preset is saved, the condition presets its step refers to (by
     `endCondition`/`preCondition` `use`, or a script step's `use`) are stored
     in the preset as a `conditions` map. On insertion, each one is:
     - copied into the target workflow's `conditions` if the workflow lacks
       that name;
     - left alone if the workflow already has the same content under it;
     - baked into the step as the resolved full condition if the workflow has
       a different preset of that name.

     This is the rule `InlineWorkflowExtract` already applies, so share its
     helper. An inserted step never dangles.

   - The pure part of insertion (substitute params, carry conditions, return
     the step plus a `conditions` patch) is one webview-safe module,
     `src/types/StepPresetMaterializer.ts`. The dashboard and the MCP server
     both use it.

7. **"New … step" inserts an empty step into the queue and opens it.** **New
   prompt step** adds a prompt step with an empty `prompt`. **New script step**
   adds a script step with an empty `script`. **New sub-workflow step** adds a
   sub-workflow step with an inline definition that has no steps. Each is
   inserted through `INSERT_WORKFLOW_STEP` as an undoable mutation (at the end,
   or after the step for **Insert step after ›**), then selected, so the
   editor opens it in edit mode with **Save**. The editor gets focus: the
   prompt or script field, or the inline definition's first control. On
   mobile the full-screen steps overlay closes first. The focus call must run
   synchronously inside the tap handler, or iOS won't open the keyboard. The
   editor's footer buttons never move or change for this. The step is
   already in the queue, and editing it uses Save, as for any existing step.

   **An empty step is an unfinished step: it loads, shows a warning, and never
   runs.** This follows the empty inline workflow:
   - **Loader:** in a working file (draft or run file), `PromptFileParser`
     turns "Empty prompt text" and "Empty script command" from rejections into
     warnings with a new `WORKFLOW_VALIDATION_WARNING_CODES` entry ("Step 3 is
     empty, so this workflow can't run until it is written or disabled"),
     exactly where and how an empty inline workflow is already allowed. An
     authored file, `ctrlyoke validate` and a parse with
     `refuseEmptyInlineWorkflows` keep rejecting an enabled empty step, as
     they reject an empty inline workflow. The same applies to an empty
     `finalStep` prompt. A script step reference with an empty `use` stays an
     error everywhere, because that is a broken reference, not an unfinished
     step.
   - **Panel and editor:** the row reads _Empty prompt_ / _Empty script_ in
     the description color, with the shared warning border from
     `utils/dropdownValidation.ts`. The editor shows placeholder text ("Write
     a prompt…", "Enter a command…") that is never written to the file.
   - **Run and dry run:** starting or resuming a run refuses while any
     enabled, still-pending step is empty, and names the steps. The dry run
     reports them. A disabled empty step is fine. A step added while a run is
     in progress, and reached while still empty, fails as an internal error
     under its `errorBehavior` (default: stop). This is the rule already used
     for an unresolvable preset reference. It is never sent to a harness or a
     shell.
   - **Editing:** Save may leave a step empty. `RunContinuationService`'s
     "must keep a non-empty prompt" check becomes the same warning, so an
     author can clear a step and come back to it.
   - **Not relaxed:** **Send** and **Queue** still refuse an empty draft. The
     only way to create an empty step is New … step (or writing one in the
     file). `append_step` and `edit_step` still reject an empty prompt from an
     agent: an agent has no reason to queue an unfinished step.
   - **Never auto-deleted.** An empty step the author leaves stays in the
     queue, with its warning, until they write it, disable it or delete it.
     Removing it on deselect would turn a click elsewhere into a silent
     delete.

   Why not starter text ("Please edit me", `echo "please edit me"`)? It would
   run: an agent would spend a turn on it, or the script would pass as a
   success, and a diff would show it as a finished step. Making starter text
   safe would need the same "can't run" check, with fake text added on top.
   Why not a draft in the editor? The step wouldn't appear in the panel until
   the author pressed Queue, and that is the step people miss.

   The schema needs no change: it already accepts an empty `prompt` and
   `script`. The loader, the run-start and dry-run checks, and the step runner
   are what change. Check each reader that trims or expands prompt text
   (`ExecutionPreviewService`, `WorkflowExecutor`) for an assumption that the
   text is non-empty.

8. **Saving a step as a preset.**
   - **Step context menu:** **Save as Preset…** for a single step, a queue
     step or the final step. It is hidden for a multi-selection.
   - **Editor:** a **Save as preset** icon button in the editor header (next to
     the existing header actions), for the draft or the step being edited. It
     saves what the editor currently shows, unsaved edits included.
   - Both open one **Save as preset** dialog with these fields:
     - **Name**, validated, with a warning if it would shadow another preset;
     - **Description**;
     - **Save to**: This workflow / User library / Workspace library. Library
       saves go through `UPDATE_GLOBAL_SETTING` after a fresh settings reload,
       exactly as the panel's Save to library does;
     - **Params:** every `{word}` found in the prompt text (or, for a script,
       in its `env` values) is listed with a checkbox. Checking it declares a
       param, with a description and default;
     - **Available to agents (MCP)**, on by default.
   - **What's kept:** the step as written, with its condition references
     carried as in decision 6. **What's stripped:** `_runtime`, step ids, and
     parallel group membership. A sub-workflow step with a relative `workflow`
     path keeps the path, and the dialog warns that a library preset resolves
     it against whichever workspace it is used in.
   - Saving under an existing name of the same scope asks before replacing it.

9. **Agents queue step presets with `append_step`.** A new queue item,
   `{ preset: "<name>", params?, name?, worktree? }`. It is accepted alone,
   between other items, and as a parallel member.
   - The key is `preset`, not `use`, because `use` already means a condition
     preset on a script item, and the two lookups differ.
   - **Which presets an agent may use:** the workflow's map plus the library,
     skipping any entry with `mcp: false`. Built-ins are available only once
     they are copied into the library or the workflow map, so an orchestrator's
     list contains only presets someone chose. Workspace-scope library entries
     are behind workspace trust (decision 12).
   - The step is materialized at append time by `StepPresetMaterializer`, as
     condition and worktree presets already are. A script preset's params go
     into `env` and `mcpLiteralEnvKeys`.
   - `worktree: { use }` is allowed only on a prompt preset, which makes it a
     lane the same way a prompt item does. A workflow-type preset appends the
     sub-workflow step the author saved. That is a new kind of step for MCP,
     but the author wrote and approved all of it.
   - Agents can't override anything else (harness, model, prompt text). An
     agent that wants a variation writes a plain prompt item.
   - An unknown name, a hidden name, or a missing required param is rejected,
     and the error lists the usable presets and their params.
   - `workflow_status` adds `metadata.stepPresets`: each entry has `name`,
     `type`, `description`, `source` (workflow or library) and `params`
     (name, description, required).
   - `edit_step` is unchanged: an inserted step is an ordinary step.

   All of this is additive within the current MCP contract.

10. **Managing presets.**
    - **Settings:** a **Step presets** page next to Templates
      (`TemplatesSection.tsx`). It uses the shared `PresetCatalogEditor` from
      the worktree plan, single column, and list-beside-editor when wide:
      - built-ins first and read-only, with **Duplicate**;
      - then the active scope's library, with the other scope's entries shown
        read-only and labelled, as on the condition card;
      - a collapsed row shows the name, a type chip, the description, "Hidden
        from agents" when `mcp: false`, and the step's first line truncated;
      - an expanded row has description, params, the MCP toggle, rename,
        delete and **Edit step**.
    - **Edit step** opens the preset's step in `StepEditor` under a new editor
      target, `{ kind: PRESET, source, name }`, with a banner reading "Editing
      preset 'fix-tests' (user library)". **Save** writes the step back to the
      preset; the editor offers neither Send nor Queue. This reuses the full
      editor (harness and model pickers, conditions, script Source select)
      instead of building a second step form in settings. On mobile the
      settings page closes and the editor takes the screen.
    - **Properties panel:** a collapsed **Step presets (N)** section on the
      workflow's own map, built on the same catalog editor, with **Save to
      library** through the shared `PresetRowControls`. It has no include
      checkboxes: library presets are usable everywhere without being copied
      in.

11. **The step counter moves to a sub-row.** Directly under the header, a 22 px
    row (hidden while the queue is empty) shows compact status chips:
    - **Progress:** "4/12 done", or "12 steps" when idle;
    - **Running N**, always shown while N > 0, since it is the count that
      changes most;
    - **Failed N** and **Skipped N**, only when non-zero.

    Multi-selection replaces the row's content with "N selected" and a Clear
    link. A narrow panel shows icons and numbers only. The existing tooltip
    breakdown stays. Retry counts are left out: they live in attempt data, not
    `STEP_STATUS`, and the retry-row work in
    `WORKFLOW_STEP_PANEL_IMPROVEMENTS.md` is the place to surface them. The
    collapsed `StepChipRail` is unchanged.

12. **The library is sensitive.** Workspace-scope `stepPresets` joins
    `SENSITIVE_WORKSPACE_SETTINGS`. Its entries are scripts, prompts and
    sub-workflow references that agents may queue by name, the same reasoning
    as `conditionPresets`.

13. **The empty steps panel teaches adding a step.** It keeps "No workflow
    steps yet", and below that offers:
    - a primary **Add a step** button that opens the Add step menu;
    - **Create from Template**, now secondary, and still hidden for an inline
      projection;
    - a short hint: "Or write a prompt in the editor and press **Queue (+)** to
      add it, or **Send** to run it now." On mobile, where the editor sits
      behind the overlay, it reads "…in the editor below the steps list…";
    - the tech-support agent and docs pointers, as today.

## Settings shape

```jsonc
{
  // Library: name -> preset ($defs/stepPreset in the workflow schema).
  // Built-in names are reserved.
  "stepPresets": {
    "typecheck-and-fix": {
      "description": "Type-check and fix every error",
      "step": {
        "name": "Type check",
        "prompt": "Run npm run typecheck and fix every error.",
      },
    },
    "review": {
      "description": "Independent review of the last commit",
      "mcp": false,
      "step": { "prompt": "Review the last commit…", "model": "opus" },
    },
  },
}
```

There are no `defaults.stepPresets`. Nothing is seeded (decision 4).

## Schema changes (in place: workflow v2, settings v3)

- **Workflow schema:**
  - `$defs/stepPreset`: `{ description?, params?, mcp?, conditions?, step }`.
    `step` is `$ref: #/$defs/workflowStep`. `params` maps a name to a subset of
    `templateVariableMetadata`. `conditions` is a map of `conditionPreset`
    holding the carried presets (decision 6).
  - `stepPresets` in `workflowOnlyProperties`, a map of `stepPreset`, allowed
    where `worktreePresets` and `conditions` are.
  - `_templateMeta.stepPresets: string[]`.
  - Descriptions say the preset is copied in when it's used and is never
    substituted in place. `VarSubstitutionPolicy` needs entries for every new
    location; its coverage test requires them.
- **Settings schema:** `stepPresets`, referencing the workflow schema's
  `$defs/stepPreset`. A library name equal to a built-in is a validation
  error. `WorkflowDefaultsSchemaCoverage.test.ts` opts `stepPresets` out of
  settings defaults, with the reason "presets are copied when used, never
  seeded".
- Everything here only widens the schemas, so no file valid against today's v2
  or v3 becomes invalid, and the existing migrations need no change. Check
  `git tag` before stage 1: if a release has shipped v2/v3 by then, this needs a
  real bump.
- The parity guard (`schemaUiPropertyRoundTrip.integration.test.ts`) gets
  `stepPresets` in `UI_CONTROL_IDS` once the panel section exists (stage 5).
  Until then it goes in `NOT_AUTHORABLE`, with a note pointing here.

## Stages

**Dependency:** stages 3 and 5 use `PresetCatalogEditor` and the generalized
row and settings helpers. The worktree plan has landed them
(`components/shared/`), so no extraction is needed here.

### Stage 0: Add step menu, counter row, empty state (no presets)

Ships on its own and fixes the discoverability problem.

1. **Empty steps (engine, decision 7):** loader warnings instead of
   rejections, the run-start and resume refusal, dry-run reporting, the
   run-time internal error, and the relaxed `RunContinuationService` check.
   Do this first: the menu depends on it.
2. `buildAddStepMenuItems` with the three **New … step** rows and
   **Manage presets…** (hidden until stage 5). Wire it into the header button,
   the blank-area menu and **Insert step after ›** in the step menu. Each row
   inserts its empty step through `INSERT_WORKFLOW_STEP`, then selects and
   focuses it.
3. The _Empty prompt_ / _Empty script_ row label, the warning border, and the
   editor placeholders.
4. The status sub-row (decision 11), and `StepCounter` refactored into it.
5. The new empty state (decision 13).
6. Tests:
   - parser warnings for empty prompt and script steps, while an empty `use`
     stays an error;
   - run start and resume refused, a disabled empty step allowed, the dry
     run report, and the run-time error for an empty step reached mid-run;
   - Save leaving a step empty;
   - `append_step`/`edit_step` still rejecting empty prompts;
   - menu items and disabled reasons, insert-and-select, mobile overlay close
     and focus, the counter row's states.

   Docs: the steps panel page and the empty-step behaviour. CHANGELOG under
   **Added** (the menu) and **Changed** (the counter, the empty state, and
   empty steps loading with a warning instead of failing).

### Stage 1: Schema, built-ins, materializer

1. The schema edits above, then `npm run schema:update`.
2. `BuiltInStepPresets.ts`, reserved names, and `_templateMeta.stepPresets` in
   `TemplateManager`.
3. `StepPresetMaterializer.ts`: lookup order, param validation and
   substitution (prompt text versus script `env`), condition carry-in shared
   with `InlineWorkflowExtract`, and stripping.
4. Settings plumbing: `CtrlYokeSettings.ts`, `ConfigurationUtils`,
   `SETTING_PATHS`, sensitivity, and per-scope payloads in the webview settings
   store.
5. Tests: materializer cases (declared versus undeclared placeholders, `@`
   quoting, a script param never reaching the script text, missing required
   params, each condition carry-in case), template instantiation including an
   unknown name, settings validation of a reserved name.

### Stage 2: Presets in the Add step menu

1. The three preset submenus, with the condition `any` presets and favorites
   (decision 5).
2. The params form (modal or sheet) and insertion through
   `INSERT_WORKFLOW_STEP`, with the `conditions` patch in the same mutation so
   one undo removes both.
3. Tests: insertion of each type, params, condition carry-in, a favorite with
   and without a file, inline projection, the read-only states.

### Stage 3: Save as preset

1. **Save as Preset…** in `useStepContextMenu` (and the final step's menu),
   and the editor header button.
2. The dialog (decision 8), writing to the workflow map or a library scope.
3. Tests: what is kept and stripped, param detection, the replace
   confirmation, the scope writes not leaking across scopes.

### Stage 4: MCP

1. The `preset` queue item in `MCP_APPEND_QUEUE_ITEM_FLAT_SCHEMA` and
   `McpAppendStepArguments`, materialized through `StepPresetMaterializer`.
2. `metadata.stepPresets` in `workflow_status`, and the `append_step`
   description.
3. Update the `workflow-orchestrator` agent template and the `ctrlyoke-syntax`
   skill where they describe what an orchestrator can queue.
4. Tests in `McpServer.test.ts`: alone, between prompt items, as a parallel
   member, as a lane; `mcp: false` and built-ins hidden; params validation and
   literal env; workflow-type presets; the error text.
5. Docs: `docs/reference/mcp-tools.md`. CHANGELOG under **Added**.

### Stage 5: Managing presets

1. The settings **Step presets** page and **Manage presets…** in the menu.
2. The `PRESET` editor target in `StepEditor`, which saves back to the preset.
   This is the largest UI change: every `selectionTarget.kind` branch in
   `StepEditor` needs a decision for the new kind.
3. The panel's **Step presets (N)** section, and the parity guard update.
4. Tests mirroring the condition card's (rounds 5–7 of the conditions plan),
   plus editing a preset in the editor and saving it back.
5. Docs: a "Step presets" section in the workflows docs, covering the menu,
   saving, settings and MCP.

**Library writes are per entry** (pass 7). Every dashboard write to a
library map (`stepPresets`, and the existing `conditionPresets` and
`worktreePresets` Save to library and settings cards) sends
`UPDATE_GLOBAL_SETTING` with path `<setting>.<name>`: the preset to set it,
no value to delete it. A rename is a set plus a delete. A whole-map write
would delete the entries an untrusted workspace withholds from the dashboard
(`getScoped`), and could overwrite a stale copy.

**The `PRESET` editor target** (pass 7 design, from reading the editor):

- `EDITOR_TARGET_KINDS.PRESET` (`DashboardConstants.ts`) and a
  `{ kind: PRESET, source: workflow | workspace | user, name }` member of
  `EditorSelectionTarget` (`editorStore.ts`), with a `preset:<source>:<name>`
  key in `selectionTargetKey` and `editorTargetKey`, so unsaved edits are
  cached per preset like any other target. `originalPreset` in the store,
  cleared wherever `originalPromptData` is. An `openPresetEditor(source, name,
preset)` action modelled on `enterEditMode`.
- `isEditMode` is "not the draft", so the footer is already Cancel/Update with
  no Send, Queue or Ctrl+Enter. The Update button reads **Save** and Delete is
  hidden. The header mode text reads "Editing preset: <name>", a banner reads
  "Editing preset 'fix-tests' (user library)", and **Save as preset** is
  hidden.
- Disabled for a preset: delete, dry run, prompt-file conversion, and the
  inline sub-workflow controls that need a wrapper in a workflow (Open,
  Extract, Copy). A file-path sub-workflow and Browse still work.
- The editor's condition catalog is the workflow's `conditions` merged with
  the preset's carried `conditions` (one selector, used wherever the editor
  reads `workflowProperties.conditions`).
- Save builds the step with the same builder as the execution-preview
  snapshot (extract it from `getExecutionPreviewEditorSnapshot` in
  `utils/executionPreview.ts`), re-reads the preset from its source so
  description, params and `mcp` edited meanwhile survive, re-captures with
  `captureStepPreset`, and writes it back (`saveWorkflowStepPreset` with
  `expectExisting: true`, or the library entry write). Then it leaves the
  target, as Cancel does.
- Leaving: selecting a queue step caches the preset's edits; a workflow
  switch leaves the target (as for queue steps). No confirm dialog.
- Opening: one helper, `openPresetInEditor`, used by the settings page and
  the properties panel. It closes the settings drawer (an overlay in both
  layouts), and on mobile the workflow properties and steps overlays.

## Deferred

- **A search field in the Add step menu.** Add one once a library is big
  enough to need it. `ContextMenu` would get an optional filter row.
- **A per-workflow allowlist of library presets for MCP.** Today an author can
  hide a preset from agents globally (`mcp: false`) but can't hide library
  presets from one workflow's orchestrator. Wait for a real need.
- **A keyboard shortcut for the Add step menu.**
- **Params for workflow presets** (for example, passing `vars` to the child).

## Progress

### Done

- 2026-12-06, pass 1: verified "Today's state" against the code and corrected
  it (empty inline workflows load only in working files; the worktree plan's
  shared catalog pieces have landed; dashboard inserts go through
  `insertWorkflowStepAfterIndex`).
- 2026-12-07, round 1 (reviewed in pass 2). The engine step and the
  empty-step display step committed nothing (the first gave up, the second
  stopped because the first's work was missing), so stage 0 items 1 and 3 are
  only partly done:
  - 3b8ada1be: the Add step menu (stage 0 item 2). `buildAddStepMenuItems` and
    `buildAddStepSubmenu` (`utils/addStepMenu.ts`), the header **Add**
    button, **Add step ›** in the blank-area menu, **Insert step after ›** in
    the step menu, `useAddStep` (insert, wait for the echo, select by the new
    step id, focus synchronously in the tap and again after selection),
    availability shared with Paste Step (`utils/stepInsertAvailability.ts`),
    and `INSERT_WORKFLOW_STEP.source` (`INSERT_STEP_SOURCES`) so the inline
    undo label is no longer "Clipboard paste". It also did the **loader half**
    of decision 7: an `EMPTY_STEP` warning for an empty top-level prompt or
    script step in a working file (`PromptFileParser.emptyStepWarnings` and
    `rejectEmptyStep`), still an error in authored files and launch parses.
  - 81746d0ab: the status sub-row (decision 11, `StepCounter` refactored in
    place) and the new empty state (decision 13).
  - Review fixes (pass 2): two doc comments the round displaced (above
    `INLINE_PROJECTION_UI_TEXT` and `emptyInlineWorkflowWarnings`) and a stray
    CHANGELOG blank line.

- 2026-12-07, round 2 (reviewed in pass 3). Stage 0 is complete; stage 1 is
  half done.
  - 0e43e3f74: empty steps, validation half. `isEmptyStep`, `emptyStepField`
    and `isUnfinishedStep` (`src/types/CtrlYokeTypes.ts`, webview-safe). One
    warning path (`PromptFileParser.emptyStepWarnings`, the only source of
    `EMPTY_STEP`), covering the queue, parallel members, `finalStep` and
    multi-step inline definitions. Disabled empty steps allowed everywhere.
    Save may empty a step (`assertStepHasRequiredContent` `allowEmptyText`);
    `assertEditKeepsStepText` keeps MCP `edit_step` and `ctrlyoke step edit`
    strict, and `append_step` rejects an empty prompt.
  - 007b55115: empty steps, runtime half. `unfinishedStepsRefusal` in
    `WorkflowStartupPipeline.execute` (start, continue, re-run) and
    `WorkflowInstance.resume` (stays paused). A run file loads its empty
    steps (`allowEmptySteps`) so the refusal can be state-aware. Dry run
    reports `unfinishedSteps` (dashboard banner, CLI section, additive
    `--json`). Mid-run, `EmptyStepError` takes the `ScriptStepReferenceError`
    route, before any harness or shell call.
  - 55ceed6e7: empty-step display. _Empty prompt_ / _Empty script_
    (`EMPTY_STEP_LABELS`, `getEmptyStepLabel`), warning border (dropped for a
    disabled step), editor placeholders, chip tooltip, output step names.
  - 89893835b: stage 1 part 1. `$defs/stepPreset`, root and inline
    `stepPresets`, `_templateMeta.stepPresets`, settings `stepPresets`,
    `StepPreset` type, `VarSubstitutionPolicy` entry, `BuiltInStepPresets.ts`
    (`fix-tests`, `lint-and-commit`, `merge-branch`), template copy through the
    shared `effectiveTemplatePresets`, round-trip through the sanitizer and
    `copyWorkflowLevelProperties` (which now also keeps `_templateMeta`).
    Parity: `stepPresets` is in `NOT_AUTHORABLE` and the settings
    `PENDING_UI_PARITY`, both until stage 5.
  - Review fix (pass 3): the empty-step display change had replaced the final
    step editor's loop-back placeholder (`EDITOR_PLACEHOLDER_TEXT.FINAL_PROMPT`)
    with "Write a prompt…". Restored, with a test.

- 2026-12-07, round 3 (reviewed in pass 4). Stage 1 is complete.
  - 158acdac9: template instantiation leaves a step preset's declared params
    as written and does not list them as template variables
    (`src/utils/TemplatePresetParams.ts`, `mapTemplateScalars`,
    `TemplateManager.extractTemplateVariables`).
  - a2ad5cb8d: `src/types/StepPresetMaterializer.ts` (webview-safe):
    `listStepPresets`/`findStepPreset` (`STEP_PRESET_SOURCES`, `forMcp`),
    `materializeStepPreset` (params, `literalEnvKeys`, condition carry-in
    through `decidePresetCarry`, optional `defaultMaxRetries` for a baked end
    condition), `captureStepPreset`, `findPlaceholderCandidates`. The
    placeholder syntax moved to `src/utils/TemplatePlaceholders.ts`, which
    `TemplateManager` delegates to; `src/utils/JsonDeepEqual.ts`.
  - c855a6b19: settings plumbing. `SETTING_PATHS.STEP_PRESETS`,
    `ConfigurationUtils.getStepPresets`, default `{}`, workspace sensitivity,
    `stepPresets` in the global settings payload and `stepPresetsByScope` in
    the full settings payload, store fields, reserved built-in names in the
    settings schema (`propertyNames.not.enum`, tested against
    `getReservedStepPresetNames()`).
  - Review fix (pass 4): preset param names allowed `_`, `-` and a capital
    first letter, but substitution used the template pattern
    (`[a-z][a-zA-Z0-9]*`), so `{target_branch}` was silently never filled.
    Param names are now `^[A-Za-z][A-Za-z0-9_]*$` (no hyphen, so every name
    is also env-safe) and the materializer matches them with
    `STEP_PRESET_PARAM_PATTERN`.

- 2026-12-07, round 4 (reviewed in pass 5). Only the host half of stage 2
  landed; both UI steps (Codex) quit without changing anything.
  - 13c9fb288: `INSERT_WORKFLOW_STEP.conditions`, applied by one helper
    (`src/utils/ConditionsPatch.ts`, `mergeConditionsPatch`,
    `ConditionsPatchConflictError`) in the same write as the step for the
    draft (`PromptQueue.insertStepAfterIndex` through
    `persistDefinitionMutation`'s definition properties), run file
    (`WorkingFileManager.insertStepAtRun`) and inline projection (one
    `applyEdit`); the handler re-sends workflow properties after a patch.
    `INSERT_STEP_SOURCES.PRESET` ("Add step preset"). The workflow's own
    `stepPresets` reach the webview as a `WORKFLOW_READ_ONLY_PROPERTY_KEYS`
    entry (out of undo, reset and the sanitizer; `EditableWorkflowProperties`
    for the panel). `stepPresetLibrary: { user, workspace }` in the global
    settings payload (workspace trust-filtered by `getScoped`).
    `useEffectiveStepPresets()` with `selectOwnStepPresets` /
    `selectStepPresetScope`. `npm test` green in pass 5.

- 2026-12-07, round 5 (reviewed in pass 6). Stage 2 is complete.
  - 5e4418031: `ContextMenu` items take `description` (secondary text, in the
    accessible name) and a `{ type: "heading", label }` entry that keyboard
    navigation skips.
  - 6149326b3: **Prompt / Script / Workflow presets ›** in the shared menu
    model (all three entry points), condition presets that fit a script step
    under "This workflow's condition presets", `useAddStepPreset`
    (materialize in the webview, `INSERT_WORKFLOW_STEP` with the conditions
    patch and `source: PRESET`, select without focus, materialize errors
    through `notifyUser`), `StepPresetParamsModal` (reuses
    `TemplateVariableField`), the insert-and-wait logic extracted to
    `utils/insertStepAndWait.ts`. CHANGELOG and `docs/guide/dashboard.md`.
  - f2d1a3463: **Favorite workflows** under **Workflow presets ›**.
    `RecentWorkflowEntry.originalFile` (absolute, favorites only, dropped when
    the file is gone). A file favorite asks the host for the reference through
    `NORMALIZE_SUB_WORKFLOW_STEP_FILE` (`utils/favoriteWorkflowReference.ts`,
    `targetKey` prefix) and inserts `{ type: workflow, workflow }`; a draft-only
    favorite goes through the existing inline copy request and confirmation
    (`inlineCopyStore.requestInsert`) and is inserted at the menu's position.
    `INSERT_STEP_SOURCES.FAVORITE` ("Add favorite workflow").
  - `npm test` green in pass 6.

- 2026-12-07, round 6 (reviewed in pass 7). Stages 3 and 4 are complete.
  - ee7341f52: `SET_WORKFLOW_STEP_PRESET` (`applyStepPresetMutation` in
    `src/utils/StepPresetMutation.ts`: name pattern, schema check against
    `$defs/stepPreset`, `expectExisting` guard, built-in names allowed) for
    the draft, a run file (`WorkingFileManager.updateStepPresetAtRun`, read
    under the definition lock) and an inline projection; properties re-sent
    on change. Webview senders `saveWorkflowStepPreset` /
    `deleteWorkflowStepPreset`.
  - b98be5263: **Save as Preset…** in the step and final step menus and a
    header button in `EditorSection` (captures unsaved edits through
    `getExecutionPreviewEditorSnapshot`); `SaveStepPresetModal` (name, shadow
    warning, This workflow / User / Workspace, params, MCP toggle,
    relative-path warning, replace confirmation). `stepPresets` left the
    settings `PENDING_UI_PARITY` list because the dialog is a live control.
  - a28a8c94d: the MCP `{ preset, params?, name?, worktree? }` item
    (`src/utils/McpStepPresetResolver.ts`), carried conditions applied in the
    same queue write (`appendStepsToRun` / `appendStepsToActiveParallelGroup`
    take a conditions patch), `metadata.stepPresets`,
    `ConfigurationUtils.getStepPresetLibrary()` (trust-filtered, shared with
    the dashboard payload), the `append_step` tool view.
  - 7d7b68359: `docs/reference/mcp-tools.md`, the orchestrator agent
    template, the syntax skill, CHANGELOG.
  - Review fix (pass 7), 2c9775426: the dialog's library save wrote the
    scope's whole `stepPresets` map, which would delete an untrusted
    workspace's withheld entries. It now writes `stepPresets.<name>` only,
    with a config-service test that a pending entry survives and stays
    pending. `npm test` green in pass 7 (before the fix; the fix's own tests
    pass).

- 2026-12-07, round 7 (reviewed in pass 8). Stage 5 is complete, with three
  bugs left for round 8 (see Next).
  - a16c89e65: per-entry library writes. `utils/presetLibraryWrites.ts`
    (`setPresetLibraryEntry`, `deletePresetLibraryEntry`,
    `applyPresetLibraryChanges`, which refuses dotted names). It is used by
    `PresetRowControls`, `SaveStepPresetModal`, the condition presets card
    (`DefaultsValidationPage`) and `WorktreePresetsCard`. Reset deletes each
    visible entry, so an untrusted workspace's withheld entries survive.
  - 9bd0aafcd: Settings → **Step Presets** tab (`StepPresetsSection`, shared
    `components/shared/StepPresetsEditor.tsx`), and **Manage presets…** in
    the Add step menu (`revealGlobalSetting`, which closes the mobile steps
    overlay first). `STEP_PRESET_PARAM_NAME_PATTERN` added.
  - e1f9c9278: the `PRESET` editor target (`editorStore`
    `openPresetEditor`/`originalPreset`, `utils/editorStepBuilder.ts`
    `buildEditorStep` extracted from the execution-preview snapshot,
    `utils/presetEditor.ts` `savePresetEditorEdit`/`openPresetInEditor`,
    `useEditorConditionCatalog`). **Edit step** appears on the settings
    page's active-scope rows.
  - 9d0cca78c: the properties panel's **Step presets (N)** section (on the
    Validation tab, under Condition presets; root and multi-step inline
    definitions), `applyWorkflowStepPresetChanges`, and the parity guard
    (`stepPresets` moved to `UI_CONTROL_IDS`).
  - 8a64000e1: the "Step presets" guide section
    (`docs/workflows/end-conditions.md#step-presets`, beside condition
    presets), with links from the dashboard guide and MCP reference.
  - Review fixes (pass 8), 28099a770: `applyPresetLibraryChanges` compares
    with `jsonDeepEqual` (key order no longer forces a write), and two test
    files formatted. `npm test` green in pass 8.

- 2026-12-07, round 8 (reviewed in pass 9). The pass 8 review's three bugs
  are fixed.
  - f239ea6a1: `buildEditorStep` builds a prompt step from
    `buildPropertyUpdateValues` (as Update does), so preset Save and Save as
    preset write `secrets`, drop reset `color`/`sandbox`/`sandboxMode`/
    `additionalArgs`, and drop a blank custom end condition. Library Save
    in the `PRESET` target respects read-only settings and the shared
    workspace layer through `stepPresetTargetDisabledReason` and
    `useStepPresetWriteContext`, shared with `SaveStepPresetModal`.
  - 02be43b08: `SET_WORKFLOW_STEP_PRESET.renameFrom`, applied in one
    definition write by `applyStepPresetMutation`; the panel sends a rename
    as one message.
  - 3580f4d92: `append_step` refuses a `{ preset }` item whose step is
    unfinished (flat and as a lane); a disabled empty step is accepted.
  - Pass 9: whole-spec status confirmed against the pass 8 audit plus round
    8's fixes; `npm test` green. The spec was briefly marked complete
    (48a4474b0), then reopened for round 9 after Nathan decided that
    authored files load unfinished steps.

- 2026-12-07, round 9 (reviewed in pass 10). The spec is complete.
  - e0ddc8ec0: authored files load unfinished steps (pass 9 decision). Every
    parse allows them unless it is a launch parse
    (`refuseEmptyInlineWorkflows`); the parser's `workingFile` flag became
    `allowEmptyInline`, and stable ids still key off `runFile`. The findings
    also reach `validateWorkflowText`'s issues as warnings, so VS Code
    diagnostics show them. `ctrlyoke validate` fails with exit 2 and the
    additive `errorCode: "unfinished-steps"` (`isUnfinishedStepWarning`). A
    file child (`SubWorkflowStepRunner`) refuses by name through
    `unfinishedStepsRefusal`. CHANGELOG's Added entry, the dashboard,
    dry-run and CLI docs reworded.
  - Pass 10: diff reviewed; `npm test` green.

- 2026-12-07, cleanup pass 3: **Script presets ›** was missing whenever the
  only `any` condition presets lived in the settings library, because the menu
  read the workflow's `conditions` alone. It now also lists library (and
  built-in) `any` presets the workflow doesn't declare, under a "Condition
  presets" heading, with "From your library" as secondary text. Choosing one
  sends the preset as `INSERT_WORKFLOW_STEP.conditions`, so the step and its
  preset land in one write and one undo (`AddStepPresetMenu.conditionLibrary`,
  `useAddStepPreset.addConditionScript`'s `carry`).

### Next

Nothing. The spec is complete.

### Decisions

- **Empty steps follow the empty-inline-workflow rule exactly** (pass 1): a
  warning in a working file, still an error in an authored file, in
  `ctrlyoke validate`, and when parsed for launch. The spec's "or writing one
  in the file" therefore applies to draft/run files, which is where every
  dashboard edit lands. This keeps one rule for both kinds of unfinished step
  and gets the run-start refusal from the existing `refuseEmptyInlineWorkflows`
  launch parse. Superseded by the pass 9 decision below ("Authored files load
  unfinished steps").
- **"Manage presets…"** stays hidden until stage 5 (the page doesn't exist
  before then); the spec's stage 0 text said "stage 4", which was a typo for
  the settings page stage.
- **No separate "history view" disabled reason** (pass 2). Decision 5 listed
  one, but Paste Step has none and the Add step menu shares Paste Step's
  availability exactly. Revisit only if a history view turns out to accept an
  insert.
- **The status row is `StepCounter` itself** (pass 2), rendered as its own row
  under the header and rendering nothing for an empty queue, not a new
  component wrapping it.
- **A dry run with an unfinished step exits 1** (pass 3), as it does for an
  error diagnostic: a real run would refuse to start. A dry run of an
  authored file with an empty step still fails at parse, like any authored
  load.
- **The final step editor keeps its loop-back hint** as its placeholder (pass
  3); "Write a prompt…" is for queue steps.
- **Single-step inline shorthands skip empty-step validation** (pass 3), as
  they already skip content validation. An empty one is caught at run time by
  `EmptyStepError` inside the child. Revisit if that proves confusing.
- **Template placeholders versus preset params** (pass 3). Both use `{name}`.
  Inside a `stepPresets` entry (at the template root or in an inline
  definition), a placeholder that names one of that preset's declared
  `params` belongs to the preset: template instantiation neither lists it as
  a template variable nor substitutes it. Any other `{word}` in a preset is an
  ordinary template variable, so a template can still fill a preset's text
  (for example a test command) when it is instantiated. Round 2 shipped
  without this, so `merge-branch`-style presets authored in a template lost
  their `{branch}`.
- **Process note** (pass 2): round 1's Codex engine step quit at 9% context
  without changing anything. Large cross-cutting engine steps now go to Claude
  Code, and every prompt says to finish the work rather than stop early.
- **Reserving built-in names narrows the settings schema** (pass 4). The
  round 3 step flagged it against "only widens"; it is fine because
  `stepPresets` itself is new in this unreleased v3.
- **Preset param names** (pass 4): `^[A-Za-z][A-Za-z0-9_]*$`, one pattern
  for prompt and script presets. Prompt substitution matches any declared
  name (`STEP_PRESET_PARAM_PATTERN`), not only the narrower template
  variable form; script presets still reject names that aren't env-safe.
- **Steps have no parallel-group membership field** (pass 4). Groups are
  queue topology (`parallelGroups`), so decision 8's "strip parallel group
  membership" needs nothing in capture.
- **Carry-in is top-level only** (pass 4). Condition references inside a
  workflow-type preset's inline definition are not walked; that definition
  carries its own `conditions`. Revisit if it bites.
- **The dashboard materializes in the webview** (pass 4, for round 4). An
  inserted preset step is no more privileged than a pasted step, so the
  webview runs `materializeStepPreset` and sends the result through
  `INSERT_WORKFLOW_STEP` with a `conditions` patch; the host applies both in
  one mutation and adds only names the target still lacks (a name that now
  holds different content fails the insert rather than overwrite it). MCP
  materializes on the host (round 5). Both read workspace-scope library
  entries only when the workspace is trusted (decision 12).
- **Codex quits early on large steps** (pass 5). Round 4's two UI steps on
  `gpt-6.1-terra` read the code and stopped at about 10% context with nothing
  written, as round 1's engine step did. Large UI or cross-cutting steps go to
  Claude Code; Codex gets small, tightly scoped steps, and the step after one
  verifies its result and finishes it if it is missing.
- **Untrusted workspace presets are hidden from the settings page too** (pass
  5). `stepPresetsByScope.workspace` comes from `getScoped`, which withholds an
  untrusted workspace's sensitive values, so stage 5's page cannot list or edit
  them until the user approves. Decide in stage 5 whether the page should show
  them read-only with a trust prompt, as the condition card does (check what it
  does).
- **Conditions patches can't be inserted into a joined child's frame** (pass
  5): an inline run-mode frame rejects any root-key change as read-only, so a
  preset that carries conditions fails there with that error. Acceptable; a
  preset without carried conditions still inserts.
- **Favorites need a file path on the workflow list** (pass 5).
  `RecentWorkflowEntry` has no source path; the lineage descriptor's
  `originalFile` is the one to expose. Done in round 5.
- **The params form is a centered modal on mobile too** (pass 6). The shared
  `Modal` has no bottom-sheet variant and `TemplateModal` doesn't use one, so
  decision 6's "bottom sheet on mobile" is deferred until the dashboard has a
  sheet primitive.
- **Script presets › lists `fittingPresets(conditions, SCRIPT_STEP)`** (pass
  6), the same filter as the editor's Source select, which is the `any`
  presets decision 5 means. Cleanup pass 3 widened it to the settings library
  too: a workflow name shadows a library name even when the workflow's preset
  doesn't fit a script step, since carrying the library copy in would collide
  with it.
- **A preset insert does not close the mobile steps overlay** (pass 6): it
  focuses nothing, and the author sees the step land in the list. Only
  **New … step** closes it.
- **A favorite inlined from the menu records no inline-copy provenance**
  (pass 6): `INSERT_WORKFLOW_STEP` has no provenance field, so the editor's
  "Refresh from <workflow>" isn't offered for that step. Acceptable; add the
  field if authors ask for refresh on these.
- **Saving to "This workflow" needs a host write** (pass 6). `stepPresets` is
  a `WORKFLOW_READ_ONLY_PROPERTY_KEYS` entry (out of the properties editor's
  undo/reset), so round 6 adds a dedicated set/delete mutation.
- **Saving or deleting a workflow's own preset is not undoable** (pass 7).
  Each write is one atomic definition revision, but the dashboard's undo
  covers steps and editable properties, and `stepPresets` is deliberately
  outside the properties snapshot. A library save isn't undoable either, so
  the two save targets behave alike. Revisit if authors ask for it.
- **Untrusted workspace presets stay hidden on the settings page** (pass 7).
  Workspace trust is reviewed through the native
  `ctrlyoke.reviewWorkspaceSettingsTrust` command, not a dashboard card, and
  the condition card shows nothing for withheld entries either. Per-entry
  writes keep the withheld entries safe. A "some workspace presets are
  waiting for review" hint would need a count in the payload; deferred.
- **An MCP lane bakes its carried conditions** (pass 7). A lane's inline
  definition has no `conditions`, so a prompt preset queued with `worktree`
  has its `{ use }` references resolved into the step and adds nothing to
  the workflow.
- **MCP conditions patches into a joined child are untested** (pass 7). They
  go through `ChildDefinitionTransaction`; if that frame refuses a root
  `conditions` change, the append fails with that error, as the dashboard's
  insert does (pass 5 decision). A preset with no carried conditions is
  unaffected.
- **Save as preset's "This workflow" is disabled only for an externally
  managed workflow** (pass 7). Other read-only states (an inline projection
  that can't write, a read-only lineage) are refused by the host, and the
  error reaches the user through the router's failure report.
- **A preset can hold an empty step** (pass 7). Nothing stops saving an empty
  step as a preset; inserting it from the menu gives an ordinary empty step
  with its warning. (MCP refuses one since round 8; see the next entry.)
- **MCP refuses an empty preset step; the dashboard doesn't** (pass 8).
  Decision 7 keeps agents from queueing unfinished steps, so `append_step`
  rejects a preset whose materialized step is empty and enabled (round 8).
  Saving an empty step as a preset and inserting one from the Add step menu
  stay allowed: the author sees the warning.
- **Pass 8 whole-spec audit.** Every decision, the settings shape, the
  schema changes and each stage's tests were checked against the code. Apart
  from the three round 8 bugs, everything is implemented or departs only
  where a decision above records it.
- **Step presets section placement** (pass 8): the properties panel puts it
  on the Validation tab under Condition presets, and the guide section lives
  in `docs/workflows/end-conditions.md` beside condition presets. A workflow
  map may shadow a built-in name (decision 4), so the panel reserves none;
  the library still refuses built-in names.
- **Optimistic saves** (pass 8): Save in the `PRESET` target leaves the
  target right after posting, so a host refusal (revision conflict, schema)
  loses the edits, as queue-step Update already does. Only a preset that
  vanished before Save keeps them. Accepted; revisit with the dashboard's
  general save-failure handling.
- **Authored files load unfinished steps** (pass 9, Nathan's decision;
  supersedes the pass 1 rule). A workflow file on disk with an enabled empty
  prompt or script step, an empty `finalStep` prompt, or an inline workflow
  with no steps now loads everywhere (dashboard, VS Code diagnostics, CLI)
  with its `EMPTY_STEP` / `EMPTY_INLINE_WORKFLOW` warning, exactly as a
  draft or run file does. What still refuses it:
  - **`ctrlyoke validate` fails** (non-zero exit, reported as an error) for
    either warning, because CI uses it to check that a workflow can run.
  - **Launch** refuses, naming the steps (start, continue, re-run, resume),
    and a dry run reports them and exits 1, as for a working file.
  - A script step reference with an empty `use` stays an error everywhere
    (a broken reference, not an unfinished step).
    Empty steps and empty inline workflows keep following one rule. This only
    widens what loads, so no schema bump or migration.
- **Launch parse of a multi-step inline definition with an empty step**
  (pass 10, from round 9): it fails with the raw "Empty prompt text" parse
  error rather than the named `unfinishedStepsRefusal`. It still refuses;
  loading and `ctrlyoke validate` give the named warning. Revisit if authors
  find the message confusing.
- **An authored launch with an empty inline workflow creates the draft
  first** (pass 10): the lenient load makes the draft, then the launch parse
  refuses. That matches an authored launch with an empty step, which also
  loads and then refuses, so the author can fix it from the dashboard.
