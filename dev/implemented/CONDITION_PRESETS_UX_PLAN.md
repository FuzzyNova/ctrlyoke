# Condition presets UX plan

**Status:** complete (2026-12-03). All stages implemented and reviewed. Builds on stage 2 of
`dev/implemented/MCP_STEP_EXECUTION_CONTROLS_PLAN.md`, which added the workflow
`conditions` map and MCP `{ use: "<name>" }` attachment.

## Problem

A workflow's `conditions` map is the list of gates an orchestrator may attach to
the steps it queues. Today:

- The only way to edit it is the workflow file. `WorkflowPropertiesPanel.tsx`
  edits `preCondition` and `endCondition` but not `conditions`, and the
  dashboard store and `WorkflowProperties` don't carry the field.
- There is no shared library, so every workflow declares its own presets. The
  five built-in loop templates and the four workspace loops each repeat the
  same `committed` gate, and share it with their own orchestrator steps through
  a YAML anchor.
- A preset doesn't say whether it is an end condition or a pre-condition. An
  agent can attach a retrying preset as a `preCondition`, and nothing rejects it
  (`materializeMcpConditionPreset` copies it onto whichever field was named).
- Authored steps can't name a preset; `{ use }` is MCP-only. An author who
  wants the same gate on five steps fills in the same form five times, or
  hand-writes a YAML anchor.
- Agents can't queue a script step at all (`append_step` rejects them), even
  one the author has already approved, so an orchestrator that wants "run the
  type check now" has to queue a prompt step and ask an agent to run it.

## Today's state (verified 2026-12-02)

- **Schema:** `conditions` is a map of `$defs/conditionPreset`
  (`schemas/workflow-schema.json`), which has `unevaluatedProperties: false`.
  Its `onPass`/`onFail` enums are the union of the end-condition and
  pre-condition actions. It is allowed on the workflow root and on an
  `inlineWorkflowDefinition`, so an inline workflow can declare its own map. A
  root script step file (`rootScriptStep`) and an `authoredScriptStep` can't
  declare one.
- **Where conditions live:** `endCondition`/`preCondition` on the root, steps,
  parallel members and `finalStep` all come from
  `$defs/executionProperties/properties/{endCondition,preCondition}`, each
  `oneOf [$defs/endCondition | $defs/preCondition, null]`. The same
  `$defs/endCondition` and `$defs/preCondition` also back the settings
  `defaults.endCondition`/`preCondition`, through `endConditionDefault`/
  `preConditionDefault` and a `../v1/workflow.json#/$defs/...` reference in
  `schemas/settings-schema.json`.
- **Default actions differ by kind.** `onPass` defaults to `continue`
  everywhere. An omitted `onFail` is `stopWorkflow` on an end condition (or
  retry, when it has a `retryPrompt` and a retry budget) and on a script step
  (`$defs/stepOnFail`), but `skipPrompt` on a pre-condition.
- **Script steps** (`$defs/scriptStep`) share `script`, `env`,
  `compareSource`, `operator`, `expected`, `ignoreCase`,
  `timeoutSec` and `shell` with conditions (`returns` is a removed field,
  `not: {}`, so it isn't part of a preset either), and allow only
  `continue`/`stopWorkflow` for `onPass`/`onFail`. On top of that they have
  step fields that are not part of the check: `name`, `enabled`, `color`,
  `executionMode`, `errorBehavior` and `secrets`.
- **Resolution:** `src/utils/McpConditionPresetResolver.ts` reads only
  `workingFile.conditions` and copies the preset onto the step at append time
  (`append_step` and `edit_step`, both in `src/mcp-server.ts`). Caller-supplied
  `params` become `env` entries listed in `mcpLiteralEnvKeys`, which
  `VarSubstitutionPolicy` uses to exempt them from `{{var}}` substitution. The
  module imports `McpToolDefinitions`, which imports from `src/core/`, so it
  can't be used by the webview as it is.
- **MCP and script steps:** `append_step` rejects any script step;
  `edit_step` allows only display fields and `executionMode` on one (the
  update schema has no `script` or `env`).
- **Property resolution** is `resolveExecutionProperties` in
  `src/types/ExecutionPropertyResolver.ts`: pure, never throws, and shared by
  the engine (`ExecutionPreviewService`, `ParallelGroupPreflight`,
  `SettingsPropertyResolver`) and the webview (`stepOverrideChips`,
  `replyToStep`, `useCompatibilityDiagnostics`). It falls back to
  `defaults.endCondition`/`preCondition` through `resolveNullable`. The webview
  builds its `PromptFile` from the store, which has no `conditions`.
- **Condition editors:**
  - `PromptPropertiesDrawer` (Validation page) shows a mode select per
    condition, **Inherit** / **None** / **Custom**
    (`CONDITION_SELECTION_OPTIONS_META`), with `ScriptConditionEditor` beneath
    for Custom. Condition editing is disabled for a multi-step selection.
  - `WorkflowPropertiesPanel` shows an enable checkbox per condition, with
    `ScriptConditionEditor` beneath. Unchecking writes `null` (an explicit
    "no condition"); checking seeds the form from the settings default or the
    built-in defaults. There is no inherit state at the root: the settings
    default is copied in when the working file is created. **Set as default**
    saves the panel's condition as the settings default.
  - `StepEditor` edits a script step with `ScriptConditionEditor` in the
    `scriptStep` variant, synced into separate script fields in the editor
    store.
  - `ScriptConditionEditor` takes
    `variant: endCondition | preCondition | scriptStep`. The `scriptStep`
    variant offers only `continue`/`stopWorkflow` with no retry fields, which
    is exactly the `any` action set below.
- **Defaults:** `PromptFileLoader.populateSettingsDefaults` seeds `defaults.*`
  into a new working file for any key the source file leaves undefined; an
  explicit value, including `null`, wins whole.
- **Trust:** `defaults.endCondition`/`preCondition` are workspace-sensitive
  (`SENSITIVE_WORKSPACE_SETTINGS` in `src/config/WorkspaceSensitiveSettings.ts`).
- **Template dialog order:** fields appear in the order
  `TemplateManager.extractVariables` first finds each `{variable}` in the file;
  `_templateMeta.variables` order is ignored (`mergeVariablesWithMeta` maps over
  the extracted list). This is why the loop templates put their gate after the
  prompt.
- **The loops' gate.** The built-in loops are `bug-drain-loop`,
  `bug-hunt-loop`, `large-spec-loop` (gate on `finalStep` only),
  `feature-driven-loop` and `spec-driven-loop` (gate on the `plan` step and on
  `finalStep`). The workspace loops in `.ctrlyoke/templates/` are
  `bug-drain-loop`, `bug-hunt-loop`, `smell-hunt-loop` and `yoke-driven-loop`
  (each `<name>.ctrlyoke.yaml`), all gating `finalStep`. Every one
  defines the gate inline with `&committed`, reuses it in `conditions`, and has
  a retry prompt that names the test command: `{testCommand}` in the built-in
  templates, a literal `npm test` in the workspace ones. Every loop also repeats
  the same clean-tree `preCondition` (`git status --porcelain`, `isEmpty`,
  `onFail: stopWorkflow`).
- **Migrations run on working files too.** `PromptFileParser` applies the
  `WORKFLOW_DEFINITION` migrations to every parsed file, working files included,
  before the `RUN_FILE` ones, so a run started before the bump picks up a
  migrated `conditions` when it resumes.
- **Schema versions:** `schemas/archive/v1/` exists and holds only
  `settings-schema.json`; the settings schema is at v2
  (`migrateSettingsV1ToV2`, commit `b260425b2`). The workflow schema has never
  been bumped and `MIGRATIONS[WORKFLOW_DEFINITION]` is empty, so this is the
  first workflow bump, not the first run of "Changing the schemas" in
  `CONTRIBUTING.md`. `schema:bump` also re-points the settings schema's
  `../v1/workflow.json` references to `v2`.
- **Extraction:** there is no "wrap steps into an inline workflow" action.
  `InlineWorkflowCopy` copies a workflow _file_ (or lineage) into an inline
  definition, and `InlineWorkflowExtract` writes an inline definition out to a
  new file, baking the root keys the child inherits from its parent
  (`BAKED_ROOT_KEYS`, which include `endCondition`/`preCondition`).
- **Inline inheritance:** `layerInlineRoot`
  (`src/utils/InlineSubWorkflowMaterializer.ts`, also used by the dashboard's
  `InlineInheritedLayer`) copies the parent's root `endCondition`/
  `preCondition` into an inline child as written
  (`INLINE_INHERITED_EXECUTION_KEYS`).

## Decisions

1. **Presets declare what they are used as.** A new `usedAs` field on
   `conditionPreset`: `endCondition`, `preCondition`, or `any`. It narrows the
   valid actions and where the preset can be used:

   | `usedAs`       | Usable as                                 | `onPass`/`onFail` actions          | End-only fields | `onFail` |
   | -------------- | ----------------------------------------- | ---------------------------------- | --------------- | -------- |
   | `endCondition` | end condition                             | continue, retry, stopWorkflow      | yes             | optional |
   | `preCondition` | pre-condition                             | continue, skipPrompt, stopWorkflow | no              | optional |
   | `any`          | end condition, pre-condition, script step | continue, stopWorkflow             | no              | required |

   End-only fields are `maxRetries`, `retryPrompt`, `passRetryPrompt` and
   `resumeSessionOnRetry`. An `any` preset has exactly a script step's shape,
   which is why it can also be a script step (decision 3). The name is `any`,
   not `both` or `all`: a preset is used as one of these at a time, and `all`
   reads as if it were all three at once. The UI labels it "Any (pre, end or
   script step)".

   `any` requires `onFail` because an omitted `onFail` means `stopWorkflow` as
   an end condition or script step but `skipPrompt` as a pre-condition, so the
   same preset would behave differently depending on where it was used. The
   schema enforces the table with `if`/`then` on `usedAs`. Using a preset where
   it isn't allowed is an error, from MCP and from an authored step alike, e.g.
   "preset 'committed' is used as an end condition; attach it as
   endCondition". A retry-prompt or `maxRetries` override on a pre-condition or
   script step reference is rejected the same way. `usedAs` is stripped when a
   preset is copied onto a step, as `params` already is. `usedAs` is required;
   the migration infers it for older presets (stage 1).

2. **Any condition can name a preset.** `endCondition` and `preCondition`, on
   a step, a parallel member, the final step, or the workflow root, accept
   `{ use, params?, retryPrompt?, passRetryPrompt?, maxRetries? }` as well as a
   full condition. This is the same reference object `append_step` takes, and
   it goes through the same resolver, so the override and `params` rules are
   identical.
   - **Schema placement.** The reference is added to the `oneOf` in
     `executionProperties.endCondition`/`preCondition`, not to
     `$defs/endCondition`/`preCondition`. Those defs also validate the settings
     defaults, which must stay plain conditions: settings have no
     `conditions` map to resolve against. Keeping the defs unchanged also means
     re-pointing the settings schema to workflow v2 changes nothing it
     accepts.
   - **When it resolves.** Authored references stay references in the workflow
     and working file. `resolveExecutionProperties` resolves them against the
     workflow's `conditions`, so the step editor, dry run, preflight and the
     run all see the same condition. It stays pure and never throws: a
     reference that can't be resolved comes back as an unresolved result with
     a reason, and each caller decides what that means (decision 4). Every
     caller must therefore pass `conditions`, the webview included.
   - **Agent-appended steps** keep being materialized at append time, so a
     later preset edit doesn't change work already queued.
   - **Substitution.** An authored reference's `params` values and override
     prompts are author text, so they take `{{var}}` substitution like `env`
     values and `retryPrompt` do, and need entries in `VarSubstitutionPolicy`
     (its test requires every schema location to be covered). MCP-supplied
     `params` stay literal through `mcpLiteralEnvKeys`.

3. **A script step can name an `any` preset.** A queued script step or
   parallel member may be `{ type: script, use, params? }` instead of a full
   script. The reference replaces the check fields (`script`, `env`,
   `compareSource`, `returns`, `operator`, `expected`, `ignoreCase`,
   `timeoutSec`, `shell`, `onPass`, `onFail`), which are then not allowed
   beside `use`. The step fields (`name`, `enabled`, `color`, `executionMode`,
   `errorBehavior`, `secrets`) stay on the step, because they describe the
   step, not the check. Only `any` presets qualify: an `endCondition` preset's
   retry means nothing without a prompt, and a `preCondition` preset's
   `skipPrompt` has no prompt to skip. A root script step file and an
   `authoredScriptStep` have no `conditions` map, so they can't use a
   reference. Resolution, dangling references and substitution work as in
   decisions 2 and 4: a script step whose preset is missing fails as an
   internal error under its `errorBehavior`.

4. **A reference resolves only against its own workflow's `conditions`.**
   There is no run-time fallback to settings or built-ins, so a workflow file
   means the same thing on every machine and every ctrlyoke version. Deleting
   or editing a settings library entry therefore never changes an existing
   workflow, finished or not; there is nothing to block. A run's working file
   is a copy of the workflow file, so it carries the snapshot of `conditions`
   it started with. A step inside an inline workflow resolves against that
   inline workflow's own `conditions`, never the enclosing file's, just as a
   child workflow never inherits its parent's settings.

   A reference resolves in the scope where it is **written**. A root
   `endCondition: { use: committed }` that an inline child inherits is
   resolved against the parent's `conditions` before it is layered into the
   child, so the child gets the parent's gate even when it declares no
   presets, or declares a different preset with the same name. The same goes
   for Extract baking an inherited reference into a new file (Stage 1 item 6).

   A reference can only dangle when the map lacks the name: someone removed the
   preset from that workflow, hand-edited the file, or copied a step from
   another workflow. That is allowed, and treated like the stale dropdown
   values in `dev/implemented/DROPDOWN_VALIDATION_STYLING_PLAN.md`:
   - the editor shows the shared warning border and a message ("Preset
     'committed' isn't defined in this workflow"), and the reference stays as
     written until the author changes it;
   - loading the file and the dry run report it as a warning, not an error;
   - when the step runs, the unresolvable condition or script is an internal
     error for that phase, handled by the step's `errorBehavior` (default:
     stop). It is never skipped, because silently dropping a gate is worse than
     stopping.

   Copying and extracting never create a dangling reference:
   `InlineWorkflowCopy` carries the source file's `conditions` into the inline
   definition with the steps that reference it, and `InlineWorkflowExtract`
   carries the inline workflow's own `conditions` into the new file. A baked
   inherited reference (above) is written into the new file's `conditions`
   under its name when the file doesn't define that name, and baked as the
   resolved full condition when it defines a different preset of that name.

5. **Picking a preset in an editor writes a reference, not a copy.** Every
   place that edits an end condition, a pre-condition or a script step offers
   the workflow's presets next to a custom script:
   - **Drawer** (`PromptPropertiesDrawer`): the mode select becomes
     **Inherit** / **None** / one entry per fitting preset / **Custom**. The
     Inherit label names an inherited preset, e.g. "Inherit (committed)".
   - **Properties panel** (`WorkflowPropertiesPanel`): the enable checkbox
     is replaced by the same kind of select, **None** / one entry per fitting
     preset / **Custom**. It has no Inherit entry because the root has no
     inherit state. None writes `null` and Custom seeds the form from the
     settings default, as unchecking and checking do today. **Set as default**
     is hidden while a preset is selected, because settings defaults must stay
     plain conditions (decision 2).
   - **Script step editor** (`StepEditor`): a **Source** select above the
     script lists the `any` presets and **Custom script**.

   "Fitting" means the preset's `usedAs` allows that field. When the workflow
   has no fitting presets, the preset entries are absent and the editor looks
   as it does today, plus a muted "No presets for this field" hint linking to
   the panel's presets section.

   With a preset selected, the full form is replaced by:
   - a read-only summary of the resolved preset: the script in monospace, the
     comparison in one line ("stdout is empty"), and the pass/fail actions and
     retry limit;
   - the fields a reference may set: one required input per declared param,
     and for an end condition the `retryPrompt`, `passRetryPrompt` and
     `maxRetries` overrides, each showing the preset's value as its
     placeholder;
   - **Customize**, which copies the resolved preset into the Custom form
     (dropping `usedAs` and `params`, with the param values put into `env`)
     and switches the select to Custom. This is the only way a step's check
     stops following the preset, and it is visible in the select afterwards;
   - **Edit preset**, which opens the panel's presets section at that preset,
     with a note that the change applies to every step that uses it.

   Why not pre-fill an editable form? It would make the reference pointless:
   the step would hold a copy, so fixing the preset later fixes nothing, and a
   tweaked copy looks the same as the preset in the editor. Why not hide the
   form with no way out? Tweaking a preset for one step is common, and
   Customize keeps that one click away while making the divergence explicit.
   The overrides cover the tweaks the reference contract already allows
   without leaving the preset.

   **Bulk editing.** Choosing a preset for a multi-step selection in the drawer
   is allowed, even though a custom condition still isn't: every selected step
   gets the same reference, so there is nothing to merge. Overrides and params
   stay single-step.

6. **Agents can append script steps from `any` presets.** `append_step` takes
   a new queue item, `{ type: "script", use, params?, name? }`, alongside
   prompt items, so one call can queue "implement, type-check, review" in
   order, and a script item can be a parallel member. It is not a separate
   tool: a separate `append_script_step` couldn't interleave with prompt steps
   in one atomic append. The step is materialized at append time like an
   appended condition, with its `params` listed in `mcpLiteralEnvKeys`, which
   `scriptStep` gains for this. Agents can't supply a script, `env`,
   `secrets`, `errorBehavior`, `executionMode` or a `worktree`, so an appended
   script step inherits those from the workflow as an authored script step
   that sets none would. A non-`any` or unknown preset is rejected with the
   list of usable ones. `workflow_status` adds `usedAs` to each
   `metadata.conditionPresets` entry. `edit_step` keeps rejecting script
   fields; an agent that wants a different script step removes it and appends
   another. All of this is additive within the current MCP contract.

7. **Built-in presets are defined once in code and can't be edited.**
   `committed` is the first. Its names are reserved: a settings library entry
   can't use one. Built-ins reach a workflow only by being copied into its
   `conditions`:
   - a template lists them in `_templateMeta.conditions: [committed]`, and
     `TemplateManager` copies each into the created workflow (`_templateMeta`
     is stripped from the output, so this is template-only);
   - checking one as a default in settings seeds it into new workflows.

   A built-in can't contain a template variable, so the built-in `committed`
   has a generic retry prompt: "You left uncommitted changes. Finish the work,
   make sure the project's tests pass, and commit your own files with a plain
   conventional commit message." followed by `$endCondition:stdout`. The loops
   already name the test command in every orchestrator and queued-step prompt,
   and a retry resumes that session, so the agent still knows which command to
   run. A template that wants the command in the retry prompt can override it
   on the reference (`{ use: committed, retryPrompt: ... }`).

   The repeated clean-tree `preCondition` is a natural second built-in
   (`cleanTree`, `usedAs: preCondition`), but it isn't needed for this plan; add
   it only if a template conversion would otherwise repeat it.

8. **Workflows hold copies.** The settings library and built-ins are where new
   workflows get presets, not what they point at. A workflow's copy is
   editable and only affects that workflow. The editor badges a copy that
   differs from the library or built-in entry of the same name and offers a
   reset. This keeps workflow files self-contained for the CLI, CI and other
   machines.
9. **Seed like the other defaults.** `populateSettingsDefaults` fills
   `conditions` only when the source file leaves it undefined. A file's own
   `conditions`, even `{}`, wins whole, which is what lets a workflow opt out.
10. **The template dialog follows `_templateMeta.variables` order.** Declared
    variables come first in declared order; undeclared ones follow in the order
    they appear. With built-ins, the templates no longer define `committed` at
    all, but this also frees authors to put `conditions:` or any other block
    wherever it reads best.
11. **One shared presets editor, single column.** `ConditionPresetsEditor`
    (`components/shared/`) is a vertical list of accordion rows, so it fits the
    narrow panel and a phone:
    - collapsed row: checkbox, name, a `usedAs` chip, the number of steps
      using it, and the script in monospace, truncated;
    - expanded row: a **Used as** selector, then `ScriptConditionEditor` with
      the matching variant (`endCondition`, `preCondition`, or the existing
      `scriptStep` action set for `any`, with `onFail` required), then a
      `params` list editor;
    - changing **Used as** to a value that no longer fits a step using the
      preset is allowed, and those steps show the dangling-style warning
      ("preset 'x' can't be used as a pre-condition");
    - built-in rows are read-only with **Duplicate**.

    On the settings page, the same component switches to a list beside an
    editor when the container is wide enough (`useElementNarrow`), like the
    workspace viewer's side column. The checkbox means "default for new
    workflows" there, and "included in this workflow" in the properties panel.

12. **The library is sensitive.** Workspace-scope values of the new settings
    join `SENSITIVE_WORKSPACE_SETTINGS`: they are scripts copied into every new
    workflow.

## Settings shape

```jsonc
{
  // Library: name -> preset, referencing the workflow schema's
  // $defs/conditionPreset (../v2/workflow.json after stage 1). Built-in names
  // are reserved.
  "conditionPresets": {
    "typecheck": {
      "usedAs": "any",
      "script": "npm run typecheck",
      "onFail": "stopWorkflow",
    },
  },
  // Library or built-in names copied into new workflows' `conditions`.
  "defaults": { "conditions": [] },
}
```

These are additive settings fields, so the settings schema needs no bump. A
name in `defaults.conditions` that is in neither the library nor the built-ins
is ignored, with a warning badge on the settings page. `committed` is not
checked by default: an orchestrator told to attach it would fail every queued
step in a folder that isn't a git repository.

## Stages

### Stage 0: Carry `conditions` through the dashboard

Stage 1 needs this: the webview resolves step conditions with
`resolveExecutionProperties`, and without `conditions` in the store every
authored reference would show as dangling.

1. Add `conditions` to `WorkflowProperties`, the properties payload
   (`WORKFLOW_PROPERTIES_UPDATE`) and the store, read-only for now. The reset
   handler in `WorkflowPropertiesPanel` must name every `WorkflowProperties`
   key (it uses `satisfies Record<...>`), so it must handle `conditions`
   explicitly and leave it out of what it posts until stage 5 decides how reset
   treats it.
2. Test that editing a workflow property in the panel and saving leaves the
   file's `conditions` untouched. The panel posts only the changed keys
   through `handleUpdateWorkflowProperties`, so this should already hold; the
   test guards it.

### Stage 1: Schema bump: `usedAs` and authored references

The first workflow schema bump; follow "Changing the schemas" in
`CONTRIBUTING.md` and write down anything unclear in it as you go. The script
step reference is additive, but it ships in the same bump so the schema
changes once.

1. `npm run schema:bump -- workflow` on the committed schema. Check that the
   re-pointed settings schema still accepts exactly what it did.
2. Add `usedAs` to `conditionPreset` with the `if`/`then` rules above. Add a
   `conditionReference` definition to the `oneOf` of
   `executionProperties.endCondition` and `preCondition` only (decision 2),
   and a script step reference form to `scriptStep` (decision 3), plus
   `mcpLiteralEnvKeys` on `scriptStep`.
3. Migration `1 → 2` in `src/utils/FormatMigrations.ts`, applied to each
   `conditions` map at the root and in every inline workflow. Infer `usedAs`
   from each preset's fields:
   - `retry` or an end-only field → `endCondition`;
   - `skipPrompt` → `preCondition`;
   - otherwise, an explicit `onFail` → `any`;
   - otherwise → `endCondition`. With no `onFail`, the preset's meaning
     already depended on where it was attached, and the end condition is the
     only field the MCP guidance and loop templates name.

   A preset that uses `skipPrompt` together with `retry` or an end-only field
   was never valid as either kind and fails the migration with a message
   naming it. A preset that already has `usedAs` keeps it (a file without
   `schemaVersion` counts as format 1 even if it was written for format 2). Add the fixture,
   including a working file with `_runtime`, since old runs migrate on resume.

4. Move the resolver to a webview-safe `src/types/ConditionPresetResolver.ts`
   that imports nothing from `src/core/` or `McpToolDefinitions`. Move
   `McpConditionPresetUse` to `CtrlYokeTypes.ts` as the shared reference type.
   Add the `usedAs` check, with the use site (end condition, pre-condition or
   script step) as an input. The shared resolver returns a resolved condition
   or script, or an unresolved result with a reason. The MCP layer keeps
   `summarizeMcpConditionPresets`, the ungated-steps warning and the
   tool-specific error text (pointing at `workflow_status`) and throws on an
   unresolved result. `resolveExecutionProperties` calls the shared resolver
   for authored condition references and reports an unresolved one through its
   result; the script step runner and the dry run call it for script step
   references. The loader and dry run turn an unresolved result into a
   warning; `WorkflowExecutor` turns it into an internal error under
   `errorBehavior` (decision 4).
5. `VarSubstitutionPolicy` entries for the condition reference's `params.*`,
   `retryPrompt`, `passRetryPrompt` and `maxRetries`, and for the script step
   reference's `params.*`.
6. Inline inheritance and extraction (decision 4): resolve an inherited root
   reference in the parent's scope in `layerInlineRoot`; make
   `InlineWorkflowCopy` and `InlineWorkflowExtract` carry `conditions` and
   handle a baked inherited reference.
7. Built-in presets (`src/types/BuiltInConditionPresets.ts`),
   `_templateMeta.conditions` support in `TemplateManager`, and the
   `_templateMeta.variables` ordering change in `mergeVariablesWithMeta`.
8. Convert the five built-in loops and the four workspace loops: drop the
   `&committed` anchor, the inline gate and the `conditions` block, list
   `committed` in `_templateMeta.conditions`, and put
   `endCondition: { use: committed }` where the gate was (`finalStep` in all
   nine; the `plan` step too in `feature-driven-loop` and `spec-driven-loop`).
   Remove the comments that explain placing the gate after the prompt for
   dialog order. No loop overrides the retry prompt: the built-in loops'
   `{testCommand}` and the workspace loops' literal `npm test` both give way
   to the built-in's generic prompt (decision 7).
9. Tests: migration and fixtures (workflow file and working file), `usedAs`
   rejection from MCP and from an authored step, `any` without `onFail`
   rejected, authored-reference resolution (step, parallel member, final step,
   root inheritance, inline workflow using its own map), script step
   references (run, dry run, non-`any` preset rejected, check fields beside
   `use` rejected), dangling reference as load warning and run-time error,
   template instantiation, dialog order, extraction copying presets.
10. Docs: regenerate the reference pages with `npm run schema:update`; update
    `docs/workflows/end-conditions.md` (presets and references), the script
    steps page, and `docs/reference/mcp-tools.md`. CHANGELOG: the bump under
    **Changed**, presets and references under **Added**, dialog order under
    **Changed**.

### Stage 2: Agents append script steps

Depends only on stage 1 (decision 6).

1. Add the `{ type: "script", use, params?, name? }` item to
   `MCP_APPEND_QUEUE_ITEM_FLAT_SCHEMA` and its parallel form, and to
   `McpAppendStepArguments`. Replace the blanket script-step rejection in
   `append_step` with materialization through the shared resolver.
2. Add `usedAs` to `McpConditionPresetSummary` and the `workflow_status`
   description; update the `append_step` description and the
   `workflow-orchestrator` agent template and `ctrlyoke-syntax` skill where
   they describe what an orchestrator can queue.
3. Tests in `McpServer.test.ts`: appending a script item alone, between prompt
   items and as a parallel member; params validation and literal env; non-`any`
   and unknown presets rejected; inherited execution fields; disallowed fields
   rejected by the input schema.
4. Docs: `docs/reference/mcp-tools.md`. CHANGELOG under **Added**.

### Stage 3: Pick presets in the editors

Decision 5. Reads presets from the stage 0 store field; authors can already
define them in the file.

- A shared `ConditionSourceSelect` and `PresetReferenceSummary` (read-only
  summary, param inputs, overrides, Customize, Edit preset) in
  `components/shared/`, used by all three editors.
- `PromptPropertiesDrawer`: preset entries in the mode select, the
  "Inherit (preset)" label, and preset selection for multi-step selections.
- `WorkflowPropertiesPanel`: replace each condition's enable checkbox with
  the None / presets / Custom select, and hide **Set as default** for a
  preset. Update the panel tests that toggle the checkbox.
- `StepEditor`: the Source select for script steps, with `use` and `params`
  added to the editor store's script fields so a reference round-trips.
- A reference to a name the workflow doesn't define, or a preset whose
  `usedAs` no longer fits, keeps its value and shows the shared warning border
  and message from `utils/dropdownValidation.ts` (decision 4); the select
  shows the missing name as its value.
- Until stage 4 lands, Edit preset opens the workflow file at the preset.

### Stage 4: Edit a workflow's presets in the dashboard

- Build `ConditionPresetsEditor` on top of the existing
  `ScriptConditionEditor` variants (decision 11).
- Add a collapsed "Condition presets (N)" section under End Condition in
  `WorkflowPropertiesPanel`, writing `conditions` through the stage 0 field.
  Every listed entry is in the workflow, so no checkbox yet. Point Edit preset
  here.
- Removing a preset that steps still reference is allowed; those steps then
  show the warning.

### Stage 5: Settings library and defaults

- `conditionPresets` and `defaults.conditions` in
  `schemas/settings-schema.json`, `CtrlYokeSettings.ts`, `ConfigurationUtils`
  and `SETTING_PATHS`, marked sensitive.
- A "Condition presets" card on `DefaultsValidationPage` with built-ins first,
  read-only.
- Seed in `populateSettingsDefaults`. "Reset all to default" replaces
  `conditions` with the seeded defaults but keeps any preset a step or the
  root still references, so a reset never leaves a dangling reference.

### Stage 6: The library in the properties panel

- The panel lists the union of built-in, library and workflow names; the
  checkbox copies an entry in or removes it. Workflow-only entries are
  labelled.
- The "differs from library/built-in" badge with reset.
- "Save to library" for a workflow-only preset, using the existing scope
  selector.

## Resolved questions

1. **Removing a preset a step still references** is allowed, in settings and
   in a workflow. A settings removal can't affect any workflow (decision 4). A
   removal from a workflow's own map leaves its references dangling, and they
   show the stale-value warning until the author changes them.
2. **A preset reference on the workflow root** is allowed. It's the author's
   choice, and many presets work fine across parallel steps. The docs say why
   the loop templates don't use a root clean-tree gate.
3. **Inline workflows** resolve against their own `conditions`, and extraction
   copies what the extracted steps reference (decision 4).
4. **Selecting a preset in the UI** writes a reference and shows a read-only
   summary with the allowed overrides; Customize is the explicit way to a
   tweakable copy (decision 5).
5. **Script steps from MCP** go through `append_step`, not a new tool
   (decision 6).

## Progress

### Done

- **Round 1** (reviewed 2026-12-03, `npm test` green: extension 10068, UI
  5536, packaging):
  - Stage 0: `conditions` carried through the dashboard store, read-only,
    inline projections use their own map (`c3523eb77`).
  - Stage 1 items 1–3: schema bump to v2, `usedAs` with its `if`/`then`
    rules, the `1 → 2` migration and fixtures, `usedAs` on every in-repo
    `conditions` map (`4a62f3621`). Review fix: the migration now also rejects
    `skipPrompt` with an end-only field and keeps an existing `usedAs`.
  - Stage 1 item 4 (resolver part): webview-safe
    `src/types/ConditionPresetResolver.ts` with the use-site check; MCP
    `append_step`/`edit_step` enforce it (`73f616795`).
  - Decision 2 / Stage 1 items 4–5: authored condition references resolved
    in `resolveExecutionProperties` (all callers pass `conditions`), load and
    dry-run warnings, run-time internal error, `VarSubstitutionPolicy` entries
    (`6f4ffac98`).
  - Decision 3: script step references: schema, runner, dry run, load
    warning, dashboard round trip with a read-only display in `StepEditor`
    (`055d8206f`).

- **Round 2** (reviewed 2026-12-03):
  - Round 1 review fixes: tool view models accept a reference item,
    script/reference shape swap keeps step fields, clipboard keeps
    `mcpLiteralEnvKeys`, round-trip covers it, normalizer agrees with the
    schema on shorthand `use`, reply-to-step copies a reference as written,
    run-time tests of resolved references (`bc8f6d3b1`).
  - Stage 1 item 7: `src/types/BuiltInConditionPresets.ts` (`committed`),
    `_templateMeta.conditions` in `TemplateManager` (an unknown name throws at
    instantiation; a template's own preset of the same name wins), dialog order
    follows `_templateMeta.variables` (`85aebbc17`).
  - Stage 1 item 8: the nine loops use `{ use: committed }` (`2064b516b`).
  - Stage 2: `append_step` queues `{ type: "script", use, params?, name? }`,
    materialized at append time; `workflow_status` reports `usedAs`
    (`c8df90d4c`). Review fix: `usedAs` comparison uses
    `CONDITION_PRESET_USED_AS`.
- **Round 3** (reviewed 2026-12-03, `npm test` green: extension 10115, UI
  5579, packaging):
  - Stage 1 item 6: an inherited root reference resolves against the
    parent's `conditions` in `layerInlineRoot` (`resolveInheritedCondition`);
    one the parent can't resolve becomes an "unresolved in parent" marker that
    no child preset satisfies. Copy keeps `conditions`; Extract copies the
    parent's preset in, or bakes the resolved condition on a name clash
    (`bfd8cf603`).
  - Consistency: raw templates resolve `_templateMeta.conditions` built-ins at
    load (`effectiveTemplateConditions`, shared with `TemplateManager`); MCP
    script item run end to end; docs/CHANGELOG sweep (`8a20c4002`).
  - Stage 3: shared `ConditionSourceSelect`, `PresetReferenceSummary` and
    `utils/conditionPresetUi.ts`; drawer with multi-step preset selection
    (`be103bf79`); properties panel None / presets / Custom (`c4615f978`);
    `StepEditor` Source select (`02b48a7dc`).
  - Round 3 review findings: all six fixed in round 4.
- **Round 4** (reviewed 2026-12-03, `npm test` green: extension 10125, UI
  5610, packaging):
  - Round 3 review fixes: Customize uses the settings retry default and keeps
    the reference's overrides in its fallback, is disabled on a non-fitting
    preset, keeps `mcpLiteralEnvKeys` for literal params; script source/param
    edits mark the editor dirty; a bulk selection sharing a custom condition
    shows a disabled Custom entry; Extract writes the original reference, not
    the marker, unless the new file defines a different preset of that name
    (`860aee973`). Review fix: dropped its CHANGELOG entry (fixes to
    unreleased work).
  - Stage 4a: `ConditionPresetsEditor` (single column, Used as, params,
    add/delete/rename-when-unused, read-only rows with Duplicate,
    `renderLeading` seam for stage 6) and `countPresetReferences` in
    `src/types/ConditionPresetUsage.ts` (`f54158e72`).
  - Stage 4b: `conditions` is a writable workflow property
    (`WORKFLOW_PROPERTY_KEYS`, undo/redo); "Condition presets (N)" section on
    the panel's Validation page; Edit preset and the no-presets hint reveal it
    through `uiStore.revealConditionPresets`; reset still leaves
    `conditions` alone (`bf0077e4a`).

- **Round 5** (reviewed 2026-12-03, `npm test` green: extension 10137, UI
  5624, packaging):
  - Round 4 cleanups: per-`usedAs` actions and end-only fields single-sourced
    in `ConditionPresetResolver.ts` with a schema-agreement test;
    `countPresetReferences` takes store steps without casts (`4616fd5ea`).
  - Stage 5 backend: settings `conditionPresets` and `defaults.conditions`,
    reserved built-in names, sensitivity, `seedConditionPresets` used by
    `populateSettingsDefaults`, webview settings store (`6d39dac11`).
  - Stage 5 settings page: "Condition presets" card with built-ins read-only,
    default checkbox, unknown-name row, wide list-beside-editor layout
    (`3623a175f`). Review fix: built-ins listed first and win over a
    hand-edited library entry of the same name (`fe8d50f21`).
  - Stage 5 reset: `resetConditions` keeps referenced presets; the root reset
    reseeds, an inline projection keeps only referenced ones (`f4b2437dc`).
  - Round 5 review findings, queued as round 6 step 1: the card writes the
    merged (user + workspace) library and `defaults.conditions` back to the
    active scope, copying one scope's presets into the other; a rename can
    write a duplicate into `defaults.conditions`; inline child runs are seeded.

- **Round 6** (reviewed 2026-12-03, `npm test` green: extension 10140, UI
  5644, packaging):
  - Round 5 review fixes: the settings card edits only the active scope's
    library and defaults (`conditionPresetsByScope`/`defaultConditionsByScope`
    payload), other-scope presets read-only and labelled; rename dedupes
    `defaults.conditions`; an inline definition's child run isn't seeded;
    `PresetReferenceSummary.onCustomize` typed by use site, casts removed
    (`78c48eea0`).
  - Stage 6a: the panel's presets section lists built-in, library and
    workflow presets with an "included" checkbox and a "Workflow only" label
    (`buildPresetRows`, `togglePresetRow`, `workflowConditionsFromRows` in
    `utils/conditionPresetUi.ts`) (`32b5474a3`).
  - Stage 6b: "Differs from built-in/library" badge with undoable Reset;
    Save to library with a User/Workspace scope choice, writing only that
    scope's map (`73812e887`).
  - Review fix: scope constants instead of string literals in the settings
    card (`bde08b280`).
  - Whole-spec audit against the code (decisions 1–12, settings shape,
    stages 0–6): no functional gaps. Remaining: the panel's presets-row
    leading JSX (~140 lines inline in `WorkflowPropertiesPanel.tsx`) should be
    its own component, and two tests are thin (root "Reset all to default"
    keeping a referenced preset; Set as default hidden for a preset source).

- **Round 7** (reviewed 2026-12-03, `npm test` green: extension 10140, UI
  5647, packaging; lint and `check:docs` clean):
  - The presets-row leading controls (include checkbox, differs badge with
    Reset, Workflow only with Save to library) are a shared
    `PresetRowControls` that owns the save state;
    `workflowConditionsFromRows` drops a redundant filter; panel tests for
    the root reset keeping referenced presets (step and root-only) and for
    Set as default hidden for a preset source (`0b992b7ba`).

### Next

- Nothing. Spec complete: the round 6 whole-spec audit found no functional
  gaps, and round 7 closed the remaining cleanup and test items.

### Decisions

- **One bump, edited in place.** Round 1's schema step runs `schema:bump`
  once. The later steps that add the condition and script step references
  edit the v2 schema in place rather than bumping again. v2 isn't published
  until this lands on `main`, so this is still "the schema changes once".
- **Each step updates the docs and CHANGELOG for its own piece**, instead of
  leaving all of it to stage 1 item 10. Item 10 becomes a consistency check.
- **`finalStep` may be a script step reference.** The schema's `workflowStep`
  is shared with `finalStep` and the runner path is identical (round 1).
- **`--script-timeout` skips reference steps**, since `timeoutSec` can't sit
  beside `use`. No override path for now.
- **History, CLI JSON and import preview show a reference script step as
  `preset: <name>`**; MCP `workflow_status` step content gets an additive `use`
  field.
- **A reference resolves in the scope where it is written** (decision 4,
  added round 2): an inherited root reference uses the parent's map.
- **Reply-to-step copies a condition reference as a reference**, not as its
  resolved condition, so the reply keeps following the preset (decision 5).
- **A reference's `maxRetries` can only lower the preset's budget**; a higher
  value makes the reference unresolvable (round 2). The stage 3 override input
  should cap it at the preset's value.
- **An unknown `_templateMeta.conditions` name fails template
  instantiation** with "Unknown built-in condition preset" (round 2).
- **`append_step` returns no `effectiveSettings` entry for a script item**;
  the entries for prompt items keep their real step indices (round 2).
- **The workspace loops in `.ctrlyoke/templates/` aren't in the CHANGELOG**:
  they are this repo's own templates, not shipped ones.
- **An inherited reference the parent can't resolve** is carried into the
  child as `{ use: "(unresolved in parent) <name>" }` (round 3). The prefix
  can't be a preset name, so no child preset satisfies it. Extract must not
  write the marker into a file: it writes the original reference when the new
  file lacks that name (an honest dangling reference), and keeps the marker
  only on a name clash.
- **A resolved inherited reference loses its `{{var}}` `maxRetries` cap
  check** in the child (round 3): the parent resolves it before the child's
  substitution. Accepted; a numeric over-cap value is still rejected.
- **`endCondition`/`preCondition` are bulk-editable keys** in the drawer
  (round 3), which multi-step preset selection needs.
- **Edit preset opens the workflow file without a position** until stage 4b
  points it at the panel's presets section; the no-presets hint is plain text
  until then.
- **Renaming a preset in the editor** (stage 4): the name is editable only
  while no step, member, final step or root references it; otherwise it is
  read-only with a tooltip giving the use count. References are never
  rewritten, so a rename can't silently change other steps.
- **Seeding is per run, like the other defaults** (decision 9, round 5): a
  source file with no `conditions` key gets the checked defaults in its
  working file when a run or draft is created; nothing rewrites the source
  file. `PromptFileParser` still warns about a reference the source file
  can't resolve (the file isn't portable), while the run resolves it against
  the seeded working file. Authors who want a portable file save
  `conditions` into it (the panel writes it on the first preset edit).
- **Library presets are validated like workflow presets** (round 5): the
  settings schema references the workflow schema's `$defs/conditionPreset`,
  and a library name equal to a built-in is a settings validation error.
- **Deferred, low value:** "Did you mean" suggestions for a mistyped
  reference key (`PromptFileParser.getValidKeysAtPointer` only knows
  `$defs/endCondition` keys).
- **Library edits are per scope** (round 5 review): the settings card edits
  only the active scope's own `conditionPresets` and `defaults.conditions`,
  never the merged view, so a workspace preset is never copied into user
  settings (which would bypass the workspace trust gate) or vice versa.
- **An inline definition's child run is not seeded** (round 5 review): its
  `conditions` is its own scope (decision 4), as the panel reset already
  assumes. A child run of a workflow _file_ is seeded like any other run.
- **Stage 6 rows** (round 6): in the properties panel, an unchecked library
  or built-in row is a read-only preview; checking copies it into the
  workflow's `conditions`, unchecking removes it (allowed while referenced;
  those steps then warn). Built-in and library rows show for an inline
  projection too, since copying into an inline map is harmless. "Differs"
  is deep equality of the workflow copy against the source entry; reset
  replaces the copy. Save to library asks for the scope (user default) and
  is offered only for a workflow-only preset; names are reserved, so it
  never collides with a built-in.
- **A root-only reference survives a root reset** (round 5): use counts are
  taken before the reset replaces the root conditions, so a preset only the
  old root referenced is kept. Harmless; not worth a second pass.
- **Save to library reloads settings first** (round 6): the panel requests a
  fresh global settings payload and enables Save only once it arrives, so the
  write never spreads a stale per-scope map. It goes through
  `UPDATE_GLOBAL_SETTING`, the same path (and workspace trust handling) as
  the settings card.
- **Panel edits keep the file's `conditions` key order** (round 6): rows are
  shown built-ins first, but `workflowConditionsFromRows` writes existing
  names in their original order, with a rename in its old slot.
- **Settings defaults can name a preset** (follow-up, 2026-12-03; supersedes
  the "settings defaults stay plain conditions" part of decision 2). Once
  settings had a library, `defaults.endCondition`/`preCondition` accept
  `{ use, params?, retryPrompt?, passRetryPrompt?, maxRetries? }` naming a
  built-in or library preset: settings schema v3 (v2 shipped in 0.10.0), with
  an identity `2 → 3` migration. `src/types/SettingsDefaultConditions.ts`
  holds the rules. Fallbacks and previews read the resolved plain condition
  (`ConfigurationUtils.getDefaultEndCondition`); only seeding and the settings
  UI read the stored form (`get...Setting`). Seeding writes the reference and
  copies the preset into the run's `conditions`, even into a file's own map
  (a narrow exception to decision 9, so the reference resolves under
  decision 4); a workflow that defines a different preset of that name gets
  the resolved condition, as Extract does. An unresolvable default is seeded
  as written and warned about, never dropped. The settings page uses the
  panel's None / presets / Custom select, and the panel offers **Set as
  default** for a preset only when settings know that name with identical
  content.
