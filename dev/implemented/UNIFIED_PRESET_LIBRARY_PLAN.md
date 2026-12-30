# One rule for every preset kind

**Status:** implemented (2026-12-08; planned 2026-12-07). Follows
`dev/implemented/STEP_PRESETS_AND_ADD_STEP_MENU_PLAN.md`,
`dev/implemented/CONDITION_PRESETS_UX_PLAN.md` and
`dev/implemented/WORKTREE_PRESETS_UX_PLAN.md`.

Condition, worktree and step presets grew up separately and follow three
different rules for two separate questions:

- **Can the author pick it?** (a dashboard dropdown or menu)
- **Can an agent use it?** (MCP `append_step`, `edit_step`, `workflow_status`)

This plan gives all three kinds the same answer:

> **The author can pick any preset**: the workflow's own, the library's, and
> the built-ins. Picking a library or built-in preset where the workflow
> refers to it **copies it into the workflow**. **An agent can use only
> presets the workflow defines**, minus any marked `mcp: false`. A library
> preset reaches agents only by being copied in: referenced from a step or
> setting, or checked in the workflow's preset list.

A workflow file therefore stays self-contained. It runs, and its orchestrator
offers the same choices to agents, on any machine, without anyone's library.

## Problem

- **Picking a library condition preset takes a detour.** A condition dropdown
  (`ConditionSourceSelect`) lists only the workflow's `conditions`. To use the
  built-in `committed` you first open Validation → Condition presets, check its
  include box, then go back to the step. Until then the dropdown shows
  "No presets". The same is true of worktree presets.
- **The include box mixes two meanings.** Checking it makes the preset pickable
  _and_ lets agents use it. The only reason the box exists was the agent side:
  don't let an orchestrator attach a script the author never approved for
  this workflow. Picking in the dashboard doesn't need that guard, since the
  author is the one picking.
- **Step presets do the reverse.** The dashboard menu offers every library
  preset, which is right. But agents can also queue any library step preset
  (`listStepPresets(..., { forMcp: true })` reads the workflow map, then the
  workspace library, then the user library). So an orchestrator workflow that
  tells its agent to queue `typecheck-and-fix` works on its author's machine
  and fails everywhere else. A workflow's own `stepPresets` map is only
  needed to give a preset to agents in another environment, which is easy to
  miss.
- **There's no way to keep a preset in the workflow but away from agents.**
  Step presets have `mcp: false`; condition and worktree presets don't.

## Today's state (verified 2026-12-07)

|                                        | Condition presets                                                                                                                 | Worktree presets                                                                        | Step presets                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Workflow map                           | `conditions`                                                                                                                      | `worktreePresets`                                                                       | `stepPresets`                                              |
| Shipped                                | v0.10.0                                                                                                                           | unreleased                                                                              | unreleased                                                 |
| How a step uses one                    | `{ use }` reference, resolved against the workflow's own map only                                                                 | `{ use }` reference, resolved against the containing workflow's map                     | copied into the step when inserted; no reference           |
| Dashboard pickers list                 | workflow map only                                                                                                                 | workflow map only                                                                       | built-ins + library + workflow map                         |
| Agents may use                         | workflow map                                                                                                                      | workflow map ("without this property, agents cannot queue steps in their own worktree") | workflow map + library (not built-ins), minus `mcp: false` |
| `mcp` flag                             | no                                                                                                                                | no                                                                                      | yes (default `true`)                                       |
| Properties panel (Settings mirrors it) | Validation → Condition presets, include checkboxes over built-in + library + workflow rows (`buildPresetRows`, `togglePresetRow`) | Harness → Worktree presets, same                                                        | Validation → Step presets, the workflow map only           |
| Seeded into new workflows              | `defaultConditions`                                                                                                               | `defaultWorktreePresets`                                                                | none                                                       |

- **Pickers:**
  - `ConditionSourceSelect` (`components/shared/ConditionSourceSelect.tsx`)
    serves step `endCondition`/`preCondition`, the script step Source, and the
    workflow-level conditions.
  - The worktree picker serves `SubWorkflowStepFields` (an inline child's root
    `worktree`; a file child shows its own file's map from
    `fileSnapshot.definition.worktreePresets`) and the workflow root
    `worktree` on the Harness page.
  - The Add step menu's **Script presets ›** got library `any` condition
    presets in step presets cleanup pass 3. Choosing one carries the preset in
    through `INSERT_WORKFLOW_STEP.conditions`: the first piece of this plan,
    already done.
- **Settings** mirrors the panel's pages (Settings → Workflow →
  Harness/Validation/…): the condition presets card is on
  `DefaultsValidationPage`, `WorktreePresetsCard` on `DefaultsHarnessPage`,
  and the step presets library is a separate top-level **Step Presets** tab
  (`StepPresetsSection`).
- **MCP readers** of each map:
  - Conditions: `summarizeMcpConditionPresets`,
    `materializeMcpConditionPreset`, the ungated-steps warning and its lane
    `committed` hint (`McpConditionPresetResolver.ts`), and script `use` items
    in `append_step`.
  - Worktrees: `summarizeMcpWorktreePresets`, lane resolution,
    `MCP_NO_WORKTREE_PRESETS_MESSAGE` (`McpWorktreePresetResolver.ts`).
  - Steps: `McpStepPresetResolver.ts` through `listStepPresets` /
    `findStepPreset` with `forMcp`.
  - Lookups share `getDeclaredPreset` in `McpNamedPresets.ts`.
- **Carry-in already exists.** `mergeConditionsPatch` (`src/utils/ConditionsPatch.ts`)
  adds missing names, skips identical ones and refuses a different preset of
  the same name, in the same write as the step, for the draft, a run file and
  an inline projection. `INSERT_WORKFLOW_STEP` takes the patch. `UPDATE_PROMPT`
  and `EXECUTE_PROMPT` don't yet.
- **The editor's catalog** is `useEditorConditionCatalog`, which already merges
  the workflow's `conditions` with a step preset's carried ones in the
  `PRESET` target.

## Decisions

1. **Pickers list every preset.** Each dropdown or menu that picks a preset
   lists the workflow's own entries first, then the library's and built-ins'
   that the workflow doesn't define. The library and built-ins are merged
   through the existing `settingsConditionLibrary`-style helpers (built-in
   names are reserved). Library rows show "From your library" (built-ins:
   "Built-in") as secondary text, as **Script presets ›** does.
   `CustomSelect` has no group headers, and this doesn't add any.
   - A workflow name always wins and hides the library entry, even when the
     workflow's preset doesn't fit the field. Copying the library one in would
     collide with it.
   - Untrusted workspace library entries stay out. The library payload already
     withholds them (`getScoped`).

2. **Picking a library preset copies it into the workflow.**
   - **In a step (copy at save).** A step's pickers (`endCondition`,
     `preCondition`, the script step Source, an inline child's `worktree`)
     only change the editor's state. When the step is saved (**Update**/
     **Save**, **Send**, **Queue**, the final step's save, a multi-select
     edit), one helper works out which library presets the saved step refers
     to that the target workflow lacks. The save message carries them as a
     `conditions` / `worktreePresets` patch, applied with the step in one
     write and one undo. **Cancel** leaves nothing behind. Until the save, the
     editor's catalog (`useEditorConditionCatalog`, and a worktree
     counterpart) treats the picked library preset as resolved, so it shows
     no warning.
   - **At the workflow level (copy at pick).** The properties panel already
     writes on each change, so picking a library preset for the workflow's
     `endCondition`, `preCondition` or root `worktree` sends one
     `postWorkflowPropertiesUpdate({ endCondition, conditions })`.
   - **Where the copy goes.** It goes into the map the reference resolves
     against:
     - a top-level step: the workflow's map;
     - a step inside a multi-step inline definition: that definition's own
       map;
     - an inline child's root `worktree`: the _containing_ workflow's
       `worktreePresets`, as the resolver does.
   - **The `PRESET` editor target** copies into the step preset's own carried
     `conditions` (as `captureStepPreset` already does), never into the
     workflow.
   - **A sub-workflow step that names a file** offers only that file's own
     worktree presets. Copying a library preset in would write another file.

3. **The include checkbox stays, and means "defined in this workflow".** It
   lives on the properties panel's preset sections, over the built-in,
   library and workflow rows as today. Checking it copies the preset in, and
   picking it anywhere checks it (decision 2). The section count is the size
   of the workflow's map.
   - **Unchecking a preset that something still refers to** asks first ("2
     steps use 'committed'"). After that, every reference shows the existing
     "isn't defined in this workflow" warning. Because the library entry is
     back in the dropdown, the warning adds "choose it again to copy it back
     in". Launch refuses a missing reference, as today.
   - **Nothing is removed automatically.** A preset whose last reference
     changes to something else stays in the map:
     - an unreferenced preset is often deliberate (an orchestrator's agent
       catalog, a hand-written YAML file);
     - removing it would turn one dropdown change into two edits for undo;
     - references can sit in places that are hard to see (disabled steps,
       inline definitions, settings defaults).

     Rows with no references show **Unused** (from the existing use counts).
     An unused row is still useful while agents can use it. One that agents
     can't use either gets a warning (decision 10). **Remove unused** in the
     section header removes exactly the rows with that warning.

4. **`mcp` on every preset kind.** `$defs/conditionPreset` and
   `$defs/worktreePreset` gain `mcp: boolean` (default `true`), matching
   `$defs/stepPreset`. The library entries use the same defs, so they get it
   too. `mcp: false` hides a preset from agents: it isn't listed in
   `workflow_status`, can't be named in `append_step`/`edit_step`, and isn't
   suggested in warnings. It **never** affects the workflow's own references,
   which resolve at run time as before.
   - **Why the default is `true`:** condition presets shipped in v0.10.0 with
     "in the map means agents can use it". Defaulting to `true` keeps every
     existing workflow exactly as it is, and makes the schema change a pure
     widening.
   - **What a copy keeps:** a copy into the workflow (decisions 2 and 3)
     keeps the preset's `mcp` value as written in the library. To keep a
     library preset away from agents in every workflow it is copied into, set
     `mcp: false` on the library entry.
   - **The checkbox:** every preset editor gets an **Available to agents
     (MCP)** checkbox under the title row, as `StepPresetsEditor` has. It is
     editable wherever the row is editable:
     - in the settings library, on the active scope's entries;
     - in the properties panel, on every row the workflow defines, for all
       three kinds, so the warning in decision 10 can be fixed where it
       appears.

     A built-in or library row the workflow doesn't define is a read-only
     preview there, as today, and shows the flag it would be copied with.

   - **Defaults:** built-ins, new presets (**Add preset**, **Save as preset**,
     **Duplicate**) and existing entries without the field are all available
     to agents, so `mcp: false` only appears when someone unchecks it.
   - **One filter:** a single `agentVisiblePresets(map)` helper in
     `McpNamedPresets.ts` serves every MCP reader listed above.

5. **Agents use only the workflow's own step presets.** `append_step`'s
   `{ preset }` item and `metadata.stepPresets` read the workflow's
   `stepPresets` only (minus `mcp: false`). The library lookup and
   `getStepPresetLibrary` drop out of the MCP path. Step presets are
   unreleased, so this needs no compatibility path. The `forMcp` option of
   `listStepPresets`/`findStepPreset` becomes "the workflow catalog only,
   minus `mcp: false`".

6. **Inserting a step preset does not copy the preset in.** The inserted step
   is a plain step and refers to nothing, so there is nothing to resolve. This
   follows the rule above: presets are copied in when _referred to_ or
   _checked_. Its carried condition presets are still copied in, because the
   step refers to them. This holds until step preset references land (see
   [Follow-up](#follow-up-step-preset-references)): then the menu inserts a
   linked step, which copies the preset in.

7. **All three catalogs live on the Definitions page**, in the workflow
   panel and in Settings → Workflow. `PROPERTIES_PAGES_REDESIGN_PLAN.md`
   does the move: Context becomes **Definitions** (Variables, then a
   **Presets** group with Condition, Worktree and Step presets), the
   session controls move to Harness, the step preset library leaves its
   top-level Settings tab, and the panel stays at six tabs. That plan lands
   first and moves the sections as they are. This plan only changes what's
   inside them.
   - **The MCP page gets a summary, not a catalog:** "Agents can use 3 step,
     2 condition and 1 worktree preset", linking to the Presets group. When
     **ctrlyoke** isn't in the workflow's `mcpServers`, it adds that no agent
     can reach them.
   - **The Step presets section keeps its name**, matching **Condition
     presets** and **Worktree presets**. Step-preset references (see
     [Follow-up](#follow-up-step-preset-references)) give it a purpose beyond
     agents, which is also why it doesn't go on the MCP page. It becomes the
     same include-checkbox catalog as the other two: built-in, library and
     workflow rows, checked when the workflow defines the preset, with Edit
     step, Save to library, rename and delete on workflow rows.
     - All library presets are listed, not only those with `mcp` on. A
       library preset with `mcp: false` shows "Hidden from agents". Checking
       it copies it with `mcp: false`, and it then gets the decision 10
       warning.
     - The help text says agents can queue only the checked presets that are
       available to agents, and that the Add step menu offers every preset
       regardless.

8. **"No presets" becomes rare, not gone.** The only built-in condition
   preset, `committed`, is end-condition only. A pre-condition dropdown with an
   empty library still has nothing to offer. The row reads "No condition
   preset can be used as a pre-condition" and the dropdown gains **Manage
   presets…** (opening the condition presets card in Settings → Workflow →
   Definitions, decision 7). Worktree
   built-ins (`isolated`, `merge-back`) fit everywhere.

9. **Single-step inline definitions can define presets too** (see the next
   section). Without this, decision 2 has nowhere to copy a preset for a step
   inside a single-step inline frame, and the properties panel keeps its
   `isSingleStepInline` special case.

10. **A preset nothing can use gets a warning.** A row the workflow defines
    gets the shared dropdown warning border and "Nothing uses this preset:
    no step refers to it and agents can't use it" when both are true:
    - it has `mcp: false`;
    - its use count is 0.

    The same rule covers all three kinds. Step presets have no references
    until the follow-up, so today the warning shows on any workflow step
    preset with `mcp: false`, which is the case you asked about. The fix is
    right there: tick **Available to agents (MCP)** on the row (decision 4),
    or delete it. The section header shows a warning count while any row
    has one. Since `mcp` defaults to `true`, the warning should be rare.

11. **`defaultStepPresets` seeds new workflows**, like `defaultConditions`
    and `defaultWorktreePresets`. It is a list of built-in or library names,
    copied into a new workflow's `stepPresets` by `PromptFileLoader`'s
    seeding (`seedPresets`) and by the properties panel's reset-all. An
    unknown name is a logged warning, as for the other two. The step presets
    card on Settings → Workflow → Definitions (decision 7) gets the same per-row
    default checkbox as the condition and worktree cards. This supersedes the step presets plan's "no
    `defaults.stepPresets`, nothing is seeded", and
    `WorkflowDefaultsSchemaCoverage.test.ts` drops that opt-out. The
    checkbox on all three cards reads **Add to new workflows**,
    which stays true once step-preset references give the copies a second
    purpose.

## Single-step inline definitions

**Why they're different today.** `inlineWorkflowDefinition` has a multi-step
arm (`steps`/`finalStep`) and single-step arms (a prompt, script or workflow
step plus `worktree`, `vars`, `maxSteps`, `usageGuard`). Only the multi-step
arm accepts `conditions`, `worktreePresets` and `stepPresets`.
`INLINE_WORKFLOW_DEFINITIONS_PLAN.md` chose that on purpose: "Support these
on the multi-step form; don't accidentally widen the released file-root arms
that disallow them. A shorthand that needs catalogs can be expanded to
`steps: [...]`." The shorthand itself stays because it is the shape MCP lanes
are stored in (`{ prompt…, worktree }`) and the shape authors write for a
quick lane. The dashboard's only special case is in
`WorkflowPropertiesPanel` (`isSingleStepInline`), which hides the worktree
and step preset sections because their writes would be invalid.

There's no runtime reason for it. A single-step inline child resolves `{ use }`
against its own map like any inline definition; it just can't declare one.
Neither inline definitions nor worktree presets have shipped (not in
v0.10.0), so the inline arms can still change in place.

**Proposal:** add `conditions`, `worktreePresets` and `stepPresets` to the
single-step prompt and script inline arms (and the workflow-step arm if a
reference can occur inside it). Leave the file-root single-step arms
(`singleStepRoot`) alone: a file opened in the dashboard becomes a queue
draft, and the CLI shorthand file has no picker. Lane detection is
unaffected: `agentLaneParts` / `inlineLaneParts` already reject an inline
definition with any workflow-only key beyond a managed `worktree`, so a lane
that gains a `conditions` map simply stops being an agent-editable lane,
which is correct. Then remove `isSingleStepInline`.

The other option, the dashboard rewriting a shorthand as `steps: [step]` the
first time it needs a map, changes the YAML shape behind the author's back and
also turns a lane into a non-lane. It does that whenever a preset is picked,
not when the author chooses to add a catalog.

## Schema changes (in place: workflow v2, settings v3)

Check `git tag` before stage 1. Both versions are unreleased as of
2026-12-07 (v0.10.0 shipped workflow v1 and settings v2).

- `$defs/conditionPreset` (every `usedAs` branch, since each closes its
  properties) and `$defs/worktreePreset`: `mcp: boolean`, described as in
  `$defs/stepPreset`. Add `VarSubstitutionPolicy` entries.
- The single-step inline arms: `conditions`, `worktreePresets`, `stepPresets`
  (see above).
- `stepPresets` description: agents use only the workflow's own map.
- `worktreePresets` description: "Without this property…" becomes "only
  presets defined here, and not marked `mcp: false`".
- Settings: the library maps reference the same defs, so they pick up `mcp`.
  New `defaultStepPresets: string[]` (decision 11), shaped like
  `defaultConditions`.
- Everything widens, so no migration is needed. Narrowing the MCP step preset
  lookup (decision 5) is a behavior change to an unreleased feature.

## Stages

### Stage 1: `mcp` on condition and worktree presets

1. Schema, `npm run schema:update`, types (`ConditionPreset`,
   `WorktreePreset`).
2. `agentVisiblePresets` in `McpNamedPresets.ts`, used by every MCP reader of
   `conditions` and `worktreePresets`.
3. **Available to agents (MCP)** in `ConditionPresetsEditor` and the worktree
   preset editor, editable on the settings library's active-scope rows and on
   the properties panel's workflow rows (decision 4). "Hidden from agents" in
   the collapsed row, as on step presets.
4. The decision 10 warning and **Remove unused** for condition and worktree
   rows, using the use counts the panel already computes.
5. Tests:
   - `McpServer.test.ts`: a hidden condition preset is absent from
     `metadata.conditionPresets`, refused by `append_step`/`edit_step`, and
     left out of the ungated-steps warning;
   - the same for worktree lanes;
   - a hidden preset still resolves for an authored reference at run time;
   - the checkbox toggles `mcp` on a workflow row and is read-only on a
     preview row; the warning appears only for unused hidden rows.
6. Docs: `docs/reference/mcp-tools.md`, the condition and worktree preset
   sections. CHANGELOG: **Added** for conditions (shipped feature, new
   field); worktree presets rewrite their **Added** entry.

### Stage 2: agents use only the workflow's step presets

Needs `PROPERTIES_PAGES_REDESIGN_PLAN.md` (the Definitions page) first.

1. `forMcp` reads the workflow catalog only. Drop the library from
   `McpStepPresetResolver` and the `metadata.stepPresets` `source` values it
   no longer produces.
2. Rebuild the **Step presets** section on Definitions (where
   `PROPERTIES_PAGES_REDESIGN_PLAN.md` has put it) on `buildPresetRows`, with
   include checkboxes over built-in + library + workflow rows,
   **Available to agents (MCP)** editable on workflow rows, and the decision
   10 warning. Add the MCP page summary line (decision 7).
3. The settings step presets card on Settings → Workflow → Definitions: the
   same rows and checkboxes for the library.
4. `defaultStepPresets` (decision 11): settings schema and types,
   `ConfigurationUtils`, `SETTING_PATHS`, the payload, seeding in
   `PromptFileLoader` and the panel's reset-all, and the step presets card's
   **Add to new workflows** checkbox. Relabel the condition and worktree
   cards' checkbox to match.
5. Tests:
   - a library-only preset is refused by `append_step` with the usable list;
   - checking a library row copies it;
   - the rebuilt Step presets section and its warning, and the MCP summary
     line;
   - the settings step presets card's rows and **Add to new workflows**;
   - a new workflow is seeded from `defaultStepPresets`, and an unknown name
     logs a warning.
6. Docs: the step presets guide section, `mcp-tools.md` ("define it in the
   workflow"), the orchestrator agent template, the syntax skill, and the
   generated settings reference (`npm run schema:update`). Rewrite the step
   presets **Added** entry.

### Stage 3: single-step inline definitions declare presets

1. The schema arms, parser and normalizer acceptance, the sanitizer and
   `copyWorkflowLevelProperties` round trip.
2. Remove `isSingleStepInline` from `WorkflowPropertiesPanel`.
3. Tests: load/save fixtures for each single-step arm with each map; a lane
   with a `conditions` map isn't an agent-editable lane.

### Stage 4: pickers list library presets, with copy-in

1. A shared webview helper that lists a picker's options (workflow, then
   library and built-ins, with shadowing) for conditions and for worktrees.
   `ConditionSourceSelect` and the worktree picker use it; **Script presets ›**
   moves onto it.
2. Workflow-level pickers copy at pick (decision 2).
3. Step pickers: the editor catalog includes library presets; one
   `presetPatchForStep(step, workflowMaps, library)` helper works out the
   patch at save. `UPDATE_PROMPT`, `EXECUTE_PROMPT` (queue and send) and the
   final step's save accept `conditions` and `worktreePresets` patches,
   applied through `mergeConditionsPatch` (generalized to any preset map) in
   the same write as the step, for the draft, a run file and an inline
   projection.
4. The unchecking confirm, **Unused**, the warning's "choose it again"
   wording, and the empty-row text and **Manage presets…** (decision 8).
5. Tests:
   - picking a library preset and saving copies it in, and one undo removes
     both;
   - Cancel copies nothing;
   - an identical existing preset isn't duplicated, and a conflicting one
     refuses the save with the existing error;
   - an inline frame copies into its own map; an inline child's `worktree`
     copies into the containing map;
   - a file child offers only its file's presets;
   - the `PRESET` target copies into the preset's `conditions`;
   - unchecking a referenced preset asks first;
   - workflow-level picks write both keys in one update.
6. Docs: the dashboard guide, the condition and worktree preset sections.
   CHANGELOG: the condition preset _dropdowns_ never shipped (v0.10.0 had
   only the MCP side), so rewrite their **Added** entries under
   `[Unreleased]` rather than adding a **Changed** entry.

Stages 1–3 are independent. Stage 4 needs stage 3 for single-step inline
frames, and ships last because it changes the most UI.

## Follow-up: step preset references

Planned separately, at high priority, in
`dev/implemented/STEP_PRESET_REFERENCES_PLAN.md`: an authored
`{ preset, params }` step that stays linked to the workflow's `stepPresets`
entry and picks up preset edits until it starts, mid-run included. That is
why decision 7 keeps the name **Step presets**. When it lands, decision 6
changes: the Add step menu inserts a linked step, which refers to the preset
and so copies it in.

## Open questions

None at the moment.

## Deferred

- A search field in the pickers once libraries get long.
- Group headers in `CustomSelect` ("This workflow" / "Library" / "Built-in"),
  if secondary text proves too quiet.

## Progress

This section tracks all three plans implemented together by one
orchestrated workflow: this plan, `PROPERTIES_PAGES_REDESIGN_PLAN.md` and
`STEP_PRESET_REFERENCES_PLAN.md`. The other two point here.

### Done

- Properties pages redesign stage 0: `src/ui/icons/definitions.svg` and the
  generated custom-icon CSS (cea9dcd96).
- **Round 1 (reviewed 2026-12-07):**
  - Redesign stages 1 and 2 (ca889d7f2, merged in 6dbb25b82): the
    Definitions page (Variables, then a Presets group), the Harness Session
    group in the workflow panel and the step drawer, explicit tab icon
    kinds, Manage presets links, `DefaultsDefinitionsPage`, the Step
    Presets settings tab removed (the drawer falls back to General for an
    unknown saved tab), settings search and landmarks retargeted.
  - Unified stage 1 engine half and stage 2 item 1 (f136aaf8b): `mcp` on
    `$defs/conditionPreset` and `$defs/worktreePreset`,
    `agentVisiblePresets` in every MCP reader, `forMcp` step preset lookup
    narrowed to the workflow's own map, docs and CHANGELOG.
  - Review fixes (f7e8cc68f): a preset's `mcp` key no longer leaks into the
    resolved `endCondition`/`preCondition` (`ConditionPresetResolver`) or
    the dashboard's Customize copy (`customizeReference`); the MCP step
    preset summary's `source` is always `workflow`; changelog wording.

- **Round 2 (reviewed 2026-12-07):** all three lanes merged; `npm test`
  green on the combined result.
  - Redesign stage 3 docs and CHANGELOG, and the three redesign test gaps
    (5c27d07e3, 43999ec36). Redesign plan is complete apart from the
    screenshot recapture (see Decisions).
  - Unified stage 1 UI half (cf293795b): shared `PresetMcpControls`
    (**Available to agents (MCP)** checkbox, "Hidden from agents" chip) in
    all three preset editors, the decision 10 warning with a header count
    and **Remove unused**, `ObjectSettingHeader` in `WorktreePresetsCard`
    and `StepPresetsSection`. Unified stage 1 is done.
  - Unified stage 3 engine half (e4b1fa666, 0b72bf9f5): single-step inline
    prompt, script and workflow-step arms accept `conditions`,
    `worktreePresets`, `stepPresets`; parser, normalizer, sanitizer and
    round trips; `NON_LANE_INLINE_KEYS` gains `stepPresets` and
    `usageGuard`; the four round 1 MCP test gaps.
  - Review fixes (0d8bf12f3): stale page names in the worktrees, dashboard,
    prompt editor and sub-workflow docs; the checkbox in the CHANGELOG.

- **Round 3 (reviewed 2026-12-07):** both lanes merged (the panel lane
  ended `conflict` on CHANGELOG.md and `StepPresetsEditor.tsx`, resolved in
  fb17c25e5); `npm test` green on the combined result.
  - Step presets section and inline cleanup (97fec9305): the Step presets
    section is an include-checkbox catalog on `buildPresetRows`; every panel
    step preset change is one whole-map `SET_WORKFLOW_STEP_PRESET` write
    (`presets` form) on the draft, live run, on-disk run and inline
    projection paths; `McpPresetSummary` on the MCP page;
    `isSingleStepInline` removed; the round 2 test gaps.
  - `defaults.stepPresets` (35a6dd8ea): settings schema, types, config,
    payload, seeding in `PromptFileLoader` (unknown names warn), **Add to
    new workflows** on all three settings cards, the step presets card's
    border, settings search; the round 2 engine test gaps.
  - Review fix: the `setWorkflowStepPreset` doc comment describes the
    whole-map form.
  - Unified stages 1, 2 (except the panel's reset-all) and 3 are done.

- **Round 4 (reviewed 2026-12-07):** both lanes merged (pickers
  fast-forward, presets patch in 606f5a14d); `npm test` green on the
  combined result.
  - Pickers list library presets (40d807643): `presetPickerEntries`
    (`utils/presetPickerOptions.ts`) is the one merge/shadow/fit rule for
    `ConditionSourceSelect`, `WorktreeConfigEditor` and **Script presets ›**;
    workflow-level `endCondition`/`preCondition`/root `worktree` picks copy
    at pick in one properties update, keeping `mcp`; decision 8's empty-row
    text and **Manage presets…**; reset-all seeds `defaults.stepPresets`;
    `includesCtrlYokeServer` moved to `ExecutionPropertyResolver.ts`; the
    step preset rename-onto-reserved-name test; docs and CHANGELOG.
  - Generalized presets patch (b370ff9f0): `mergePresetsPatch`
    (`src/utils/PresetsPatch.ts`, type in `src/types/PresetsPatch.ts`) over
    `conditions`/`worktreePresets`/`stepPresets`, replacing
    `ConditionsPatch.ts`; `INSERT_WORKFLOW_STEP`, `UPDATE_PROMPT`,
    `EXECUTE_PROMPT` and `UPDATE_FINAL_STEP` carry it on the draft, live,
    on-disk run and inline projection paths; pure `presetPatchForStep`
    (`src/types/PresetPatchForStep.ts`), not yet wired.
  - Review findings carried into round 5 (step 1): see Next.
  - Stage 4 items 1 and 2 and the host half of item 3 are done.

- **Round 5 (reviewed 2026-12-07):** all three lanes ran; the step pickers
  lane ended `conflict` (CHANGELOG.md, `ConditionSourceSelect.tsx`), merged
  in 8deec7927; `npm test` green on the combined result.
  - Presets patch review fixes (ef1dd7729): a new workflow's first step
    checks the patch before any write; a completed-step edit checks it
    before rewinding; joined child views accept preset-map additions;
    `UPDATE_STEPS` carries a `PresetsPatch` on every path; one
    `PRESET_NAME_PATTERN`; `applyDefinitionProperties` is the one queue
    method. Not done: the inline projection root `worktree` copy-in (see
    Next).
  - Panel include/unused UX (ef44e865c): the unchecking confirm for
    condition and worktree presets, **Unused** on rows, the "choose it
    again" warning; docs.
  - Step pickers copy in at save (1abceae36): `stepSavePresets.ts` adds
    `presetPatchForSteps`' patch to Update/Save, Send, Queue, the final
    step's save and the multi-select edit; `useEditorResolvableConditions`
    and `useEditorWorktreeCatalog` resolve a picked library preset before
    save; the `PRESET` target copies into the preset's own `conditions`;
    docs and CHANGELOG.
  - References stage 1a (1b12a1f60): `$defs/stepPresetReference` and the
    single-step inline reference arm; `src/types/StepPresetLinks.ts`
    (expand, collapse, fingerprint, re-expand, adopt) built on
    `materializeStepPreset`; wired into `PromptFileParser`,
    `normalizeParsedWorkingFile`, the run and working file writers,
    `buildAuthoredWorkflow`, Extract, the anchor hash and CLI/file append;
    unresolved references load as placeholders and round-trip untouched.
  - Review fixes (this pass): the missing-preset warning reads "… isn't
    defined in this workflow. Choose it again to copy it back in"; the
    properties panel doc no longer claims one undo restores reset-all's
    step presets (it doesn't until references stage 2 puts `stepPresets`
    under undo).

- **Round 6 (reviewed 2026-12-07):** three lanes. Unresolved references
  (480253a53) and panel leftovers (cc6c23939) merged; the boundary lane
  ended `conflict` on `StepPresetLinks.ts`, merged in 3390a693a (`isFrozen`
  also leaves an unresolved placeholder linked). `npm test` green on the
  combined result.
  - References boundary fixes and freeze (35282285d): `readRun`,
    `ChildRunStore`, `ChildDefinitionPreflight`, `RunViewPublisher` and the
    watch coordinator's run-view read go through the read boundary; the
    discard-rewind comparison expands its base; snapshots carry no marker;
    info-level detach logging on Save/Extract; `RunFileReadBoundaryGuard`
    test; freeze at first attempt on both claim paths with
    `_runtime.presetLink`, `finalStep` stays linked, a started wrapper's
    lane root is written in full. References stage 1 item 4 is done.
  - Unresolved references (480253a53): `unresolved-step-preset` warning,
    launch/resume refusal, dry run, `validate`, the mid-run `EmptyStepError`
    path; a started unresolved placeholder keeps its reference. References
    stage 1 item 5 is done.
  - Panel and patch leftovers (cc6c23939): step preset rows count linked-step
    references (`countStepPresetReferences`); unchecked rows keep their use
    count; `PromptQueue.updateSteps`/`replaceStep` check the patch before the
    failure rewind; `ChildDefinitionTransaction` sees preset-map additions.
    Not done: the inline projection root `worktree` picker copy-in (carried
    again, see Next).
  - Review fixes (74b571a82): reset-all keeps step presets a linked step
    refers to; the unresolved refusal no longer reads ".,"; `docs/cli`
    lists `unresolved-step-preset`.

- **Round 7 (reviewed 2026-12-07):** three lanes. Preset edits merged in
  01f04b3d3 (conflict on `StepPresetLinks.ts` imports); the other two
  fast-forwarded. `npm test` green on the combined result. The two Codex
  lanes delivered only part of what they were queued for; their remainder
  is carried into round 8.
  - Preset edits reach pending linked steps (1e24ea2b5): one helper
    (`applyStepPresetMapChange` / `reexpandLinkedStepsForPresetChange`,
    `src/types/LinkedStepWrites.ts`) re-expands unchanged pending linked
    steps, `finalStep` included, whenever `stepPresets` changes, on the
    draft, live, on-disk run (`updateStepPresetAtRun`,
    `updatePropertiesAtRun`, so reset-all too) and inline projection paths;
    single-entry rename retargets, delete detaches, adding a preset resolves
    a placeholder; a run-addressed write that changed steps sends the
    snapshot; undo covers `stepPresets` (`WORKFLOW_PAYLOAD_PROPERTY_KEYS`).
    References stage 2 items 1 and 2 are done, apart from the test gaps in
    round 8.
  - Boundary leftovers, part (7b53facc3): `ExternalRunWatchCoordinator` and
    `ExternalRunWatchSession` expand through the read boundary;
    `resetStepRuntimeForRewind` keeps `_runtime.presetLink`;
    `WorkingFileManager`'s persisted write drops stale markers on the
    queue's own steps (untested); `hashText` moved to `src/utils/HashText.ts`;
    `isMultiStepDefinition` removed.
  - Panel leftovers, part (c2747f7e5): an unresolved reference fails as
    "Unresolved step preset: …"; a single-step inline projection's linked
    root isn't counted against the projection's own `stepPresets`.
  - Review fixes (488f1700b): the phase label is a constant; a stale
    "steps did not change" comment in `handleSetWorkflowStepPreset`.
    Filed `dev/bugs/backlog/lane-step-runtime-schema-warnings-in-workflow-status.md`
    (unrelated to this plan, seen in this run's `workflow_status`).

- **Round 8 (reviewed 2026-12-07):** four lanes; the panel lane
  fast-forwarded, the other three merged (b33520422, 342e9a776, 7566fcb51).
  The merge left a duplicate import in `WorkingFileManager.test.ts` that
  failed compile; fixed in the review. `npm test` green on the combined
  result.
  - Panel confirms and rename (051e716f8): the panel's rename sends the
    single-entry `renameFrom` write, so linked steps are retargeted on every
    path; rename, delete and uncheck ask first and name the linked steps
    (`stepPresetReferenceNames`). References stage 2 item 3 is done. Not
    done, for the third round: the inline projection root `worktree`
    copy-in (see Next).
  - Boundary and preset-edit leftovers (e98f63b32): the read-boundary guard
    catches more raw readers (by path, variable name, `as PromptFile`) and
    three readers were routed; the persisted-write marker drop and
    pending-rewind `presetLink` are tested; joined children didn't freeze
    linked steps (the definition is rebuilt from the wrapper), fixed with
    `run.json` `frozenSteps` (optional, additive); the round 7 test gaps.
    References stages 1 and 2 are done.
  - Insert and paste keep links (b98935ce1): clipboard copy writes the
    reference with its content; paste, insert, append and a new workflow's
    first step keep a link only when the target (with the same write's
    patch) expands the preset to the same fingerprint; the sender's
    fingerprint is recomputed. References decision 12 is done, except
    `EXECUTE_PROMPT` (see Next).
  - MCP and CLI references (b22cbbe87): `append_step { preset }` stores a
    reference, with `worktree` a linked lane; lane detection accepts a
    linked root; `workflow_status`, `run --json` and `history steps --json`
    list `preset`; `edit_step`/`step edit` detach and say so. References
    stage 4 is done.
  - Review fixes (e1df525fc): a pasted linked step takes its marker from the
    target's expansion, not the sender's `inherited` display values (a name
    the target's preset lacks was dropped on write); an MCP linked lane's
    wrapper takes only the agent's `name`, not the preset's current one.

- **Round 9 (reviewed 2026-12-08):** three lanes. Menu and list
  fast-forwarded, leftovers merged (d107d3a51); the editor lane ended
  `conflict` on `WorkflowStepSanitizer.ts`, merged in 7721c80cf (both lanes
  carried an editor-claimed `presetLink` through
  `buildWorkflowStepFromProperties`; kept the editor lane's
  `withClaimedPresetLink`, which re-fingerprints the claim). `npm test`
  green on the combined result.
  - Menu and list (83390f9db): the Add step menu inserts `{ preset, params }`
    with a `stepPresets` patch (one undo; a script preset whose params become
    env stays a copy, as MCP does); **Save as preset…** "Link this step";
    **Edit preset…** in the step menu; the link chip on step rows; Edit preset
    tooltip on Step presets rows' **Edit step**. References decisions 10 and
    11 are done, except the final step and lane roots (see Next).
  - Editor (4286726cd): the banner with Params, **Edit preset**, **Unlink**;
    read-only content fields; Send/Queue/Update keep an unchanged link
    (`linkedExecuteUpdate`, host re-checks); **Relink** on a rewound frozen
    step; the step drawer's Definitions page lists what a linked step uses;
    `docs/guide/prompt-editor.md` "Linked steps". References decisions 6 and
    8 and redesign decision 6 are done, apart from the gaps in Next.
  - Leftovers (b25570157): inline projection root `worktree` copies a
    library preset into the containing map; rename keeps the entry's slot;
    linked-step labels use the steps panel's `formatStepDisplayLabel`;
    Delete says linked steps are detached; `initializeNewWorkflow` adopts
    against the reused file's maps; the round 8 test gaps.
  - Review fix (48f919e2c): a marker-only `UPDATE_PROMPT` (Save as preset…
    "Link this step" sends only the text and marker over the stored step) is
    re-fingerprinted on the merged step, so a step with `harness`/`model`
    etc. stays linked. The merge resolution had broken it for everything but
    prompt-only steps.

- **Round 10 (reviewed 2026-12-08):** both lanes; docs fast-forwarded,
  linked-step gaps merged in fcc1b35e6. `npm test` green on the combined
  result.
  - Linked-step gaps (ec41557e4): the final step's link chip and **Edit
    Preset…**; `linkedNodeOf` (`StepPresetLinks.ts`) finds a lane wrapper's
    linked root for the chip, editor state, locks, Unlink and Send/Queue;
    Relink clears content the preset dropped and keeps only real display
    overrides; `LinkedStepUses` counts through `ConditionPresetUsage`;
    keep-link tests with `harness`, `model` and an end condition. The
    round 10 linked-step items are done.
  - Docs (c94b4a95f): `end-conditions.md` "Linked steps", the orchestrator
    template and syntax skill, the CHANGELOG step presets **Added** rewrite.
    References stage 5 is done (`mcp-tools.md` was already current). The
    lane's code half (projection undo, `child === frame`) was not done;
    carried into round 11.
  - Whole-spec audit (three read-only subagents, one per plan) found only
    small gaps, listed under round 11.
  - Review fixes (938c7aa97): `resolveWorktreePreset` no longer carries a
    preset's `mcp` key into the resolved worktree (the condition resolver
    already dropped it), with the decision 4 "hidden preset still resolves"
    test for worktrees; the media capture shoots the Definitions tab as
    `definitions-tab-800x1600.png` instead of the removed Context tab.

- **Round 11 (reviewed 2026-12-08):** both lanes; templates fast-forwarded,
  projection undo merged in a67dc5f08. `npm test` green on the combined
  result (extension 11322, ui 6384).
  - Projection undo and joined frame (c24ff4121): a projection's root
    `worktree` pick records the containing `worktreePresets` in the same
    undo entry (`undoContainingWorktreePresets`); undo and redo send the
    difference (`worktreePresetsPatchBetween`, `null` entries remove in
    `mergePresetsPatch`) with `UNDO_REDO_SYNC`; a joined run-mode frame
    refuses a containing presets patch
    (`INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE`) in `applyEdit` and
    `commitFrame`; the draft-path preset-edit re-expansion test.
  - Templates and wording (5afd8343b): references decision 16 tests in
    `TemplateManager.test.ts`; `docs/workflows/templates.md` documents
    `_templateMeta.stepPresets` and linked steps in templates; the settings
    `stepPresets` description describes linking.
  - Review fix: a stale helper name in a `PresetsPatch.ts` comment.

**Complete (2026-12-08).** All three plans are implemented; the round 10
whole-spec audit's gaps were closed in round 11. The screenshot recapture
stays with `dev/implemented/SCREENSHOTS_AND_MEDIA_PLAN.md`. All three plans
moved to `dev/implemented/`.

### Next

Nothing.

### Decisions

- Progress for all three plans lives here, in one section, so each pass has a
  single place to read. When everything is done, all three move to
  `dev/implemented/` together.
- Unified stage 2 item 1 (agents use only the workflow's step presets) runs
  in round 1 with the stage 1 engine work rather than waiting for the
  Definitions page: it is engine-only and touches the same MCP files and
  tests. The UI half of stage 2 still waits for the redesign.
- Round 2 splits unified stage 3: the engine half runs as a lane, and the
  `isSingleStepInline` removal waits for round 3 so only one lane edits
  `WorkflowPropertiesPanel`'s preset sections at a time. Until then the
  panel still hides the worktree and step preset sections for a
  single-step inline root, which stays correct (it just can't offer the
  newly allowed maps yet).
- `StepPresetsSection` on the Definitions settings page has no card border,
  unlike the other two cards. Left as is until round 3 rebuilds it.
- The panel's step preset writes replace the whole `stepPresets` map with
  the panel's copy (round 3), as its `conditions` and `worktreePresets`
  writes already do through the properties update. A stale panel can
  therefore drop an entry another client added meanwhile; accepted for
  consistency with the other two maps. Single-entry writes (Save as
  preset, the editor's `PRESET` target) still merge where written. Step
  preset references stage 2 (undo over `stepPresets`) builds on this path.
- The settings key is `defaults.stepPresets` (payload `defaultStepPresets`),
  matching `defaults.conditions` and `defaults.worktreePresets`; decision
  11's "`defaultStepPresets`" names the payload field.
- The lane steps' own final summaries weren't captured in `read_output`
  (only the lane setup's output), so round reviews rely on the diffs.
- The settings library rows get the MCP checkbox but no decision 10 warning:
  a library has no steps to count, so "nothing uses it" can't be judged there.
- The condition preset dropdowns (Source, Pre-Condition, End Condition)
  are unreleased; only the MCP side of condition presets shipped in
  v0.10.0. So stage 4's CHANGELOG work rewrites `[Unreleased]` **Added**
  entries, as round 4 did, instead of adding **Changed**.
- Round 4's step contexts list library presets before saves copy them in
  (round 5). Until round 5 lands, picking a library preset in a step saves
  a reference the workflow doesn't define and shows the existing warning;
  `docs/workflows/end-conditions.md` describes that interim state and round
  5 rewrites it.
- `presetPatchForStep` patches only references that resolve against the
  definition being saved into; references inside a nested inline
  definition resolve against its own map and are copied only when that
  definition itself is saved (as a projection).
- Redesign stage 3 screenshot recapture, for the next media pass (not
  re-captured here): `images/screenshots/context-tab-800x1600.png`, embedded
  in `docs/workflows/properties-panel.md` with an "outdated" caption, and
  any capture showing the drawer tab rail.
  `dev/implemented/SCREENSHOTS_AND_MEDIA_PLAN.md` still lists a "Context" tab.
- The round 5 review found more raw run-file readers than
  `STEP_PRESET_REFERENCES_PLAN.md`'s boundary table lists (it names only
  the two `_runtime`-only reads in `mcp-server.ts`).
  `ChildRunStore.readRunFileForDisplay` feeds MCP `workflow_status` and
  `read_output`, CLI history and the run view, so it counts as a read
  boundary; round 6 routes every such reader through
  `normalizeParsedWorkingFile` and adds the guard test.
- Until step preset references stage 2, reset-all writes `stepPresets` but
  undo doesn't restore it (`stepPresets` isn't in
  `WORKFLOW_PROPERTY_KEYS`). Accepted for one round, since stage 2 adds
  undo over `stepPresets`; the docs don't claim otherwise.
- The unchecking confirm counts references ("1 reference uses …"), not
  steps as decision 3's example says, because workflow-level conditions and
  root worktrees count too. Kept.
- Renaming a workflow step preset retargets its pending linked steps to the
  new name (they stay linked); deleting one detaches its pending linked
  steps as full steps (the write boundary's "preset missing" rule), after
  the stage 2 confirm. The references plan only said both ask first.
- Lanes queued on Codex `gpt-6-luna` in round 7 delivered only part of their
  scope and their summaries weren't captured, so round 8 puts the larger
  engine lanes on Claude `sonnet` (interactive) and narrows each lane's
  scope.
- A rename in the properties panel must retarget linked steps, as the
  single-entry `renameFrom` write does; a delete plus an add that happens to
  carry the same content is still a delete.
- An MCP linked lane stores only the agent's `name` on its wrapper; the
  preset's display fields live on the linked root, so preset edits reach
  them while the lane is pending.
- `run.json` `frozenSteps` (joined children) is an optional field within
  the child run state's `schemaVersion`; joined children haven't shipped,
  so no bump.
- Round 9 moves the leftovers lane to Antigravity because Codex's weekly
  quota was at 79%; the two references lanes are the larger, riskier work
  and run on Claude `sonnet`.
- Round 9's two lanes both made `buildWorkflowStepFromProperties` carry an
  editor-claimed `presetLink`. The merge kept the version that re-fingerprints
  the claim from the built content (never trusting the sender's fingerprint),
  and `mergeWorkflowStepUpdate` re-fingerprints again over the merged step,
  since partial updates (Save as preset… linking) send only the marker.
- Round 10 puts the docs lane on Codex despite its weekly window reading 79%
  (stale): it is mostly prose, and Claude carries the riskier webview lane.
- Codex lanes delivered only part of their scope
  (rounds 7 and 10). Round 11 gives host code to Claude and keeps Codex to a
  small, test-and-docs lane with an explicit checklist.
- "Remove unused" and the decision 10 warning count live only in the
  properties panel's section headers, not the settings library cards (a
  library has no steps to count). Matches the decision's wording.
- The audit confirmed CLI has no `append` command, so the references
  plan's "CLI `append`" boundary row has nothing to wire.
- Screenshot recapture for the media pass: the capture script now shoots
  `definitions-tab-800x1600.png`; `docs/workflows/properties-panel.md`
  keeps the old `context-tab-800x1600.png` with its "Earlier Context page"
  caption until the media pass swaps them.
