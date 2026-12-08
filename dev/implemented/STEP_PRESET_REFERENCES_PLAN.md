# Step preset references

**Status:** implemented (2026-12-08; planned 2026-12-07), high priority. Split out of
`UNIFIED_PRESET_LIBRARY_PLAN.md`. It reverses decision 1 of
`dev/implemented/STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md` ("a step preset is a
whole step, copied in when it's used").

A step can stay **linked** to a step preset in its workflow:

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

Edit `changelog-commit` once and every linked step that hasn't started yet
picks up the change. That includes the steps of a run in progress.

## Problem

- **A repeated step can only be copied.** A long workflow with ten "update
  the changelog and commit" steps holds ten copies. Fixing the wording means
  editing ten steps, and a run in progress keeps the old wording in every
  pending copy.
- **Agents queue copies too.** An orchestrator that queues the same preset
  many times produces copies that can't be fixed in one place while the run
  continues.

## Why the original plan rejected references, and why that no longer holds

Decision 1 of the step presets plan worried about readers, not lookup speed.
A lookup is a map read. But about 94 non-test files under `src/core`,
`src/utils`, `src/ui` and `src/cli` read `.prompt` or `getWorkflowStepText`.
Script-step `use` references are handled in 15 files, and threading them
through took most of a stage. If each of 94 readers resolved a reference
itself, any one that forgot would show an empty prompt in a token count, a
history label, a dry run or an MCP listing.

**This plan resolves references once, where files are read and written**,
the way parallel groups are already flattened on load and rebuilt on save:

- **Read boundary:** a linked step is expanded into a full ordinary step,
  carrying a `presetLink` marker. Every reader after the boundary sees an
  ordinary step, and none of the 94 needs to change.
- **Write boundary:** a step whose marker says it is still unchanged is
  written back as `{ preset, params, … }`.

Verified 2026-12-07, the boundaries are few:

| Boundary                                                            | Where                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authored and draft parse                                            | `PromptFileParser`                                                                                                                                                                                               |
| Run and working file read                                           | `readWorkingFileFromDisk` → `normalizeParsedWorkingFile` (`core/orchestration/RunFileReader.ts`), used by run mutations, `cli/StepCommands.ts`, `ChildRunStore`, `SubWorkflowLauncher`, `WorkflowVariantService` |
| Run and working file write                                          | `writeWorkingFileAtomicTo` (`core/WorkingFileManager.ts`); every other writer calls it                                                                                                                           |
| Authored write (Save to file, export, inline write-back, clipboard) | `buildAuthoredWorkflow` / `WorkflowStepSanitizer`                                                                                                                                                                |
| Steps arriving from outside                                         | `INSERT_WORKFLOW_STEP`, `EXECUTE_PROMPT`, MCP `append_step`, CLI `append`                                                                                                                                        |

`mcp-server.ts` also `JSON.parse`s a run file directly in two places
(around lines 1181 and 1900). Both read only `_runtime`, never steps. The
round 5 review found more raw readers that do read steps
(`RunContinuationService.readRun`, `ChildRunStore.readRunFileForDisplay` and
`readRoot`, `ChildDefinitionPreflight`, `ExternalRunWatchCoordinator`,
`RunViewPublisher`); each is a read boundary too. Stage 1 adds a test guard
so a new raw reader of `steps` fails in review rather than in a run.

## Decisions

1. **The reference.** A new queue-step arm:
   `{ preset, params?, name?, enabled?, color? }` (plus the stable `id` in
   working files).
   - It is allowed in `steps`, in parallel members, in `finalStep`, in a
     multi-step inline definition's `steps`, and as a **single-step inline
     root**. There it takes the same root keys as the other single-step
     arms (`worktree`, `vars`, `maxSteps`, `usageGuard`), so a lane can be
     `workflow: { preset: changelog-commit, params: {…}, worktree: {…} }`.
     It isn't allowed inside a preset's own `step`: no preset refers to
     another.
   - `name`, `enabled` and `color` are display fields on the reference and
     override the preset's. Everything else (prompt, harness, model,
     conditions, script, sub-workflow) comes from the preset. To change one
     of those for a single step, **Unlink** it (decision 6).
   - The shape matches the MCP `append_step` `{ preset, params, name }` item
     on purpose.

2. **Lookup:** the map of the definition the reference is written in, which
   is the existing rule for references inside inline workflows.
   - **A top-level step** uses the workflow's map.
   - **A step inside a multi-step inline definition** uses that
     definition's own map, as its condition references do. A multi-step
     inline definition is a whole workflow: it can be opened as a
     projection or extracted to a file (`InlineWorkflowExtract`), so it
     has to resolve its own references. The step picker still lists the
     parent's presets, and choosing one copies it into the inline map,
     by the unified plan's copy-in rule.
   - **A single-step inline root** is the child's step itself, written in
     the parent's definition, so it uses the **containing** definition's
     map. That matches an inline child's root `worktree` reference, which
     already resolves against the containing workflow because the parent
     prepares the child before it exists.
   - **A file child** uses its own file's map.

   There is no fallback to the library or built-ins, so the file stays
   self-contained. Choosing a library or built-in preset copies it into the
   map, by the unified plan's rule: referred to means copied in.

3. **Expansion** substitutes declared params exactly as `materializeStepPreset`
   does today: into prompt text and `name` for a prompt preset, and into `env`
   for a script preset. It carries the preset's condition references, whose
   presets live in the same workflow. `{{var}}` placeholders are left for run
   time, as for any step.

4. **The marker.** An expanded step carries
   `presetLink: { preset, params?, fingerprint }`. `fingerprint` is a stable
   hash of the expansion's content fields (everything except `name`,
   `enabled`, `color`, `id` and `_runtime`). It never reaches disk on its own;
   the write boundary turns it back into the reference. It does reach the
   webview, which uses it to show the link.

5. **The write boundary decides from the fingerprint alone.** If a linked
   step's current content still hashes to its fingerprint, it is written as
   the reference (with its display fields). If it doesn't, something changed
   it without going through the preset: an MCP `edit_step`, `ctrlyoke step
edit`, a sanitizer, a bug. It is then written as a full step, detached,
   with a log line. That makes detaching automatic for every edit path, and
   a write can never silently replace an edit with the preset's text.
   Comparing against the fingerprint rather than a fresh expansion means the
   result doesn't depend on whether the preset changed first (decision 7).

6. **The editor keeps linked steps explicit.** A linked step opens with a
   banner: "Linked to preset 'changelog-commit' · **Edit preset** ·
   **Unlink**".
   - The preset's fields show as read-only: the prompt text, harness, model,
     conditions and the rest. Display fields and the reference's **params**
     stay editable, and changing params keeps the link.
   - **Edit preset** opens the preset in the unified plan's `PRESET` editor
     target. Saving there updates every linked pending step (decision 7).
   - **Unlink** turns the step into an ordinary step with the same content,
     as one undoable edit.
   - This is the same pattern as a script step with `use`, which shows
     "Preset: <name>" instead of the check fields.

7. **A preset edit reaches every linked step that hasn't started.** Saving a
   preset re-expands every linked step in that definition that hasn't
   started (decision 8): new content, new fingerprint. This happens in the
   same mutation, for the draft, a live run (`PromptQueue`, then the usual
   persist and broadcast), an on-disk run (`mutateRunDefinition`) and an
   inline projection. Workflows are already allowed to change while they
   run: `append_step`, `ctrlyoke step edit` and the dashboard all edit
   pending steps of a running workflow. A step that already ran keeps what
   it ran, and each attempt's `ATTEMPT_STARTED` event records the exact
   prompt sent, so the output shows a reviewer when the wording changed
   between steps.

8. **A step is frozen when its first attempt starts.** From then on it is
   locked like any started step (`getStepCapabilities`). The run file stores
   its expansion as a full step, with `_runtime.presetLink: { preset,
params }` for display ("from preset 'changelog-commit'"). Retries reuse
   the frozen text. Later preset edits don't touch it, so the steps panel
   never shows a finished step with text it didn't run.
   - **`finalStep`** is the exception: it runs once per pass and stays
     linked. Each pass expands the current preset, and each pass's attempt
     records what it sent.
   - **Rewinding to a frozen step** ("start from here") leaves it frozen.
     The editor offers **Relink** if the preset still exists.

9. **Unresolvable references follow the unfinished-step rule** (the empty
   step rule from the step presets plan). An unknown name, or a missing
   required param:
   - loads with a new `WORKFLOW_VALIDATION_WARNING_CODES` warning naming the
     step and the reason;
   - expands to an unfinished placeholder step that keeps its marker, so the
     write boundary writes the reference back untouched;
   - is refused at launch (`unfinishedStepsRefusal` names it), reported by a
     dry run, and fails `ctrlyoke validate`;
   - if reached mid-run, fails as an internal error under its
     `errorBehavior` (the `EmptyStepError` path).

   A disabled one is fine. Deleting or renaming a preset that is still
   referenced asks first and names the steps, as unchecking a referenced
   condition preset does in the unified plan.

10. **The Add step menu inserts linked steps.** Choosing a preset inserts
    `{ preset, params }`, copying the preset into the workflow's map first
    if it came from the library or built-ins. The insert sends
    `INSERT_WORKFLOW_STEP` with a `stepPresets` patch, generalizing the
    existing `conditions` patch into one presets patch, so one undo removes
    both. The params form is unchanged. This replaces the unified plan's
    decision 6 ("inserting does not copy the preset in"), which holds only
    until this plan lands. **Save as preset…** on a step offers "Link this
    step to the new preset" (on by default) when saving to **This
    workflow**.

11. **Edit preset is offered wherever a linked step appears:**
    - the editor banner (decision 6);
    - **Edit preset…** in the step's context menu;
    - a link chip on the step row (preset name; click to edit the preset).

    It is also offered on every row of the **Step presets** section, which
    already has **Edit step**.

12. **Copying a linked step keeps the link.** Copying produces the authored
    reference (it goes through the write boundary). Pasting into a workflow
    that defines that preset keeps the link. Pasting into one that doesn't
    pastes the expanded content, unlinked, so it never adds a broken
    reference.

13. **MCP:**
    - **`append_step` `{ preset }`** stores the reference, so the author's
      later preset fixes reach agent-queued steps that haven't started.
      With `worktree` it stores a linked lane:
      `{ type: workflow, workflow: { preset, params, worktree: <preset copy> } }`.
      The worktree is still a copy, as lanes take today. The step resolves
      against the parent's map (decision 2).
      - Lane detection (`agentLaneParts` / `inlineLaneParts`) accepts a
        reference root whose only other root key is a managed `worktree`.
      - The lane freezes when its wrapper step starts and the child run is
        materialized (decision 8). The child's run file gets the expanded
        step.
    - **`edit_step` on a linked step** edits it and so detaches it
      (decision 5). The tool description says so.
    - **`workflow_status`** adds `preset` (the name) to a linked step's
      listing. This is additive.
    - **Lookup and visibility** are the unified plan's: the workflow's map
      only, minus `mcp: false`.

14. **CLI:** `ctrlyoke step edit` detaches like `edit_step`. `run --json` and
    the history JSON list a linked step's `preset` (additive). `validate`
    reports unresolved references (decision 9).

15. **Preset edits become undoable.** Saving a workflow preset now changes
    the visible text of pending steps, so it can't stay outside undo as it
    is today (step presets plan, pass 7 decision). `stepPresets` joins the
    dashboard's undo snapshot for definition mutations. Undo restores the
    preset and re-expands the linked steps.

16. **Templates** may contain references. They resolve against the template
    root's `stepPresets`, including built-ins copied by
    `_templateMeta.stepPresets`. A template variable in a reference's
    `params` value is substituted when the template is instantiated, like
    any template text. The existing rule that declared preset params aren't
    template variables still applies inside the preset.

## Schema (in place: workflow v2)

Check `git tag` first. As of 2026-12-07, v2 is unreleased.

- **`$defs/stepPresetReference`:** `preset` (required, the preset name
  pattern), `params` (string map), `name`, `enabled`, `color`; closed. It is
  added to the queue-step union, parallel members, `finalStep` and the
  multi-step inline `steps`. It is excluded from `$defs/stepPreset.step`.
- **A new `inlineWorkflowDefinition` arm:** the reference plus the
  single-step root keys (`worktree`, `vars`, `maxSteps`, `usageGuard`).
  Inline definitions and worktree presets are unreleased (not in v0.10.0),
  so MCP lanes are too, and the new lane shape needs no compatibility path.
- **Descriptions:**
  - the lookup scope (decision 2) and live updates while pending (decision
    7);
  - freezing once a step starts (decision 8);
  - `stepPresets` itself is no longer "copied in when it's used, never
    substituted in place".
- **`VarSubstitutionPolicy`:** `steps[].params.*` is not substituted itself.
  Its values flow into prompt text or `env`, where the usual rules apply.
- **Run files:** `_runtime.presetLink` on a frozen step. This is additive
  within the run file's `schemaVersion`.
- **Compatibility:** everything widens. An older ctrlyoke reading a file
  with references fails on the unknown arm. That's the normal
  newer-file-than-reader case, and v2 is unreleased anyway.

## Stages

Depends on `UNIFIED_PRESET_LIBRARY_PLAN.md` stage 2 (agents use only the
workflow's map, and the **Step presets** section with include checkboxes).
It doesn't depend on that plan's stages 3 or 4. This plan's insert patch
generalization (decision 10) is the same helper the unified plan's stage 4
needs, so whichever lands first builds it.

### Stage 1: the boundaries (engine)

1. The schema arm, `npm run schema:update`, types (`StepPresetReference`,
   `PresetLink`).
2. `src/types/StepPresetLinks.ts` (webview-safe):
   - `expandStepPresetReferences(definition)`, which walks the queue,
     parallel members, `finalStep` and inline definitions. It uses each
     multi-step definition's own map, and the containing map for a
     single-step inline root (decision 2);
   - `collapseLinkedSteps(definition)`;
   - `linkFingerprint(step)`;
   - `reexpandLinkedSteps(definition, presetName)`.

   Built on `materializeStepPreset`.

3. Call them at every boundary in the table above.
4. **Freeze at first attempt** (decision 8), in the step runner where
   `ATTEMPT_STARTED` is recorded.
5. **Unresolved references** as unfinished steps (decision 9): parser
   warning, launch refusal, dry run, validate, `EmptyStepError`.
6. Tests:
   - load and save round trip of every placement;
   - an edited linked step is detached on write;
   - an unchanged one stays a reference after a preset edit (fingerprint
     order independence);
   - a multi-step inline definition uses its own map; a single-step inline
     root uses the containing map; a file child uses its file's map;
   - a pending lane picks up a preset edit, and a launched one doesn't;
   - freeze at start, and `finalStep` passes re-expand;
   - unresolved references load, refuse launch and fail mid-run;
   - a guard test that every `steps` reader of a run file goes through the
     read boundary.

### Stage 2: preset edits while pending

1. `SET_WORKFLOW_STEP_PRESET` re-expands linked pending steps on every path
   (draft, live run, on-disk run, inline projection, joined child frame),
   then broadcasts steps as well as properties.
2. Undo covers `stepPresets` (decision 15).
3. The delete and rename confirmation naming referencing steps (decision 9).
4. Tests:
   - editing a preset mid-run changes pending linked steps, leaves the
     running and finished ones, and shows in the next attempt's
     `ATTEMPT_STARTED` prompt;
   - undo restores both;
   - CLI `step edit` detaches.

### Stage 3: dashboard

1. Add step menu inserts linked steps, with the `stepPresets` patch
   (decision 10). **Save as preset…** "Link this step".
2. The editor banner, read-only fields, params editing, **Edit preset**,
   **Unlink**, **Relink** (decisions 6 and 8).
3. Edit preset everywhere (decision 11). Copy and paste (decision 12).
4. Tests for each.

### Stage 4: MCP and CLI

1. `append_step` stores references (decision 13), `workflow_status` lists
   `preset`, `edit_step` detaches, CLI JSON (decision 14).
2. Tests in `McpServer.test.ts` and the CLI suites.

### Stage 5: docs

The step presets guide section ("Linked steps"), `mcp-tools.md`, the
dashboard guide, the orchestrator template and the syntax skill. CHANGELOG:
step presets are unreleased, so rewrite their **Added** entry to describe
linked steps.

## Deferred

- **Overriding preset fields on a reference** (for example `model` on one
  linked step). Unlink covers it for now. Revisit if authors keep
  unlinking only to change one field.
- **Library fallback for references.** Rejected: workflows stay
  self-contained.
- **A multi-step inline definition falling back to the parent's map.**
  Rejected for the same reason: the definition must still resolve when
  opened on its own or extracted to a file. The picker's copy-in covers the
  convenience.

## Progress

Tracked in `UNIFIED_PRESET_LIBRARY_PLAN.md` → Progress, which covers all three
plans.
