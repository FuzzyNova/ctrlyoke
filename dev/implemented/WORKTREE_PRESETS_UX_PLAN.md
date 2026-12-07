# Worktree presets UX plan

**Status:** complete (2026-12-06). All stages landed and passed a
requirement-by-requirement audit in round 7. Gives the workflow's `worktreePresets` catalog full
parity with what `dev/implemented/CONDITION_PRESETS_UX_PLAN.md` built for
`conditions`:

- a catalog editor;
- authored references, and picking a preset in the editors;
- built-in presets and template seeding;
- a settings library and default presets;
- the panel's library rows;
- settings defaults that name a preset.

It also adds named worktrees as a preset form. `worktreePresets` itself came
from D14 of `dev/implemented/WORKFLOW_STEP_PLAN.md`.

## Problem

`worktreePresets` is the list of worktrees an orchestrator may queue lanes
into (`append_step` with `worktree: { use: "<preset>" }`). Today:

- The only way to edit it is the workflow file. `WorkflowPropertiesPanel.tsx`
  edits the workflow's own `worktree` but not `worktreePresets`, and the
  dashboard store and `WorkflowProperties` don't carry the field.
- The schema-UI parity guard didn't notice. `worktreePresets` is listed in
  `NOT_AUTHORABLE` in
  `src/test/integration/schemaUiPropertyRoundTrip.integration.test.ts` ("not
  edited as a dashboard execution property"; added with the feature in
  `f82a1b473`). The guard's UI-control check only covers authorable
  properties.
- There is no shared library, so every workflow declares its own presets, and
  there is no way to give new workflows a default set.
- Only agents can use a preset. An author who wants the workflow, or an inline
  child, to run in the same worktree a preset describes has to copy its
  fields.
- A preset can only be a managed worktree. An author who wants an
  orchestrator to keep feeding one long-lived side branch (a docs branch, a
  spike, a branch they will review and merge themselves) cannot express that.

## Today's state (verified 2026-12-06)

- **Schema:** `workflowOnlyProperties.worktreePresets` is a map from name
  (`^[A-Za-z][A-Za-z0-9_-]*$`) to `$defs/managedWorktreeConfig`
  (`{ mode: managed, merge?, keep?, base?, setup? }`). It is allowed on the
  workflow root and on a multi-step `inlineWorkflowDefinition`. Single-step
  inline roots and root workflow/script step files can't declare it. The
  named form is an anonymous object branch of `$defs/worktreeConfig`'s
  `oneOf` (`{ mode: named, branch, directory?, base?, setup? }`). `worktree`
  is a workflow-only property: it sits on the workflow root, an inline
  definition's root, and root workflow/script step files, never on an
  individual step.
- **Settings:** `defaults.worktree` exists (edited on `DefaultsHarnessPage`,
  seeded into the panel's Worktree editor through `seedDefaults`). There is no
  worktree preset library. `WorkflowDefaultsSchemaCoverage.test.ts` opts
  `worktreePresets` out of settings defaults. Its stated reason, "would let
  settings supply setup scripts MCP agents can attach", is the same one
  `conditions` gives there. `conditions` nevertheless got a library, made
  sensitive (decision 12 of the conditions plan). Both opt-out reasons are
  stale once this ships.
- **Resolution** (`src/utils/McpWorktreePresetResolver.ts`):
  `materializeMcpWorktreePreset` copies the preset by value at append time;
  `wrapPromptStepAsLane` wraps the prompt step into
  `{ type: workflow, workflow: { …prompt, worktree: <copy> } }`. MCP lanes
  hold copies, never references.
- **Lane shape:** `inlineLaneParts`/`agentLaneParts` treat a step as an
  editable lane only when its inline worktree is `mode: managed`;
  `MCP_EDIT_STEP_LANE_GUIDANCE` says the same.
- **MCP reporting:** `summarizeMcpWorktreePresets` returns
  `{ name, merge, setup }` for `workflow_status` `metadata.worktreePresets`.
- **Named worktree concurrency is already safe:**
  - Every run takes an exclusive lease on its execution root for its lifetime
    (`ExecutionRootLeaseManager`, `EXCLUSIVE_WORKTREE`). A second run on the
    same named worktree fails at start with `ExecutionLeaseConflictError`
    ("Execution root is in use: workflow …, run …"). It never shares the tree.
  - `ParallelGroupPreflight` refuses a parallel group in which two members'
    children name the same branch (`WORKTREE_COLLISION`).
- **Named never merges:** the named form has no `merge`/`keep`. ctrlyoke never
  commits, merges or removes a named worktree.
- **Workspace sensitivity:** `WorkspaceSensitiveSettings.ts` already treats a
  worktree object's `setup` and `directory` as sensitive
  (`worktreeSetupCommand`, `worktreeDirectoryPath`). The condition library is
  registered under `SETTING_PATHS.CONDITION_PRESETS` and
  `SETTING_PATHS.DEFAULTS_CONDITIONS`.
- **Condition-preset code to generalize, not copy:**
  - `src/types/BuiltInConditionPresets.ts` (`effectiveTemplateConditions`,
    `seedConditionPresets`, `resetConditions`, reserved names);
  - `src/types/SettingsDefaultConditions.ts` (library lookup,
    `canSaveReferenceAsDefault`, resolving and seeding a default reference);
  - `src/types/ConditionPresetUsage.ts` (`countPresetReferences`);
  - `src/ui/webview-react/utils/conditionPresetUi.ts`:
    - source select values: `conditionSourceToValue`/`FromValue`;
    - `referenceWarning`, `customizeReference`;
    - name helpers: `presetNameError`, `uniqueCopyName`, `renamePreset`;
    - library rows: `buildPresetRows`, `togglePresetRow`,
      `workflowConditionsFromRows`;
  - components `ConditionPresetsEditor`, `PresetRowControls`,
    `ConditionSourceSelect` and `PresetReferenceSummary`.

  Much of it is not specific to conditions.

- **Docs and templates that describe presets:** `docs/workflows/sub-workflow-steps.md`,
  `docs/reference/mcp-tools.md`, `src/templates/agents/workflow-orchestrator.agent.md`,
  and `src/templates/workflows/spec-driven-loop.ctrlyoke.yaml` (its own `lane`
  preset: managed, `merge: true`, `setup: "{laneSetup}"`).

## Decisions

Numbered so each matches the conditions plan where one exists.

1. **Presets may be named worktrees, with warnings.** A preset is the managed
   or the named object form. Shorthands (`true`, a bare branch string) are
   not accepted, so a catalog entry always says its `mode`.

   D14 excluded named so "lanes in one group can never collide on a named
   branch". The engine already enforces that: the exclusive lease and the
   `WORKTREE_COLLISION` preflight make a collision fail a lane before it
   runs, never share a tree. The author writes every field of a named preset,
   just as they write `setup`, so it gives agents no new power. Sequential
   lanes into one named worktree are a real use case.

   The cross-workflow collision (a named preset checked as a default lands in
   every new workflow, so two workflows' lanes contend for one branch) is
   real. It fails safely, though: the later lane fails at start, the error
   is retryable, and it names the owning run. So it is allowed with a
   warning (decision 9), not forbidden.

   What the author has to know:
   - **One at a time.** Two members of one parallel group can't use one named
     preset (preflight refuses the group). A lane from it fails at start while
     any other run holds that worktree: another workflow's lane, or the
     author's own run on that branch.
   - **Shared state.** The next lane starts in the worktree the last one left,
     with its commits and any uncommitted changes. A dirty directory isn't
     switched to a different branch. `committed` matters even more here.
   - **No merge.** ctrlyoke never merges a named lane's branch. The lane has no
     `mergeOutcome`, and the orchestrator template's integration step leaves
     it alone.

   Where they're told:
   - **Every named preset row** (panel and settings card): "Lanes from this
     preset share one worktree: they run one at a time, each starts where the
     last one left off, and ctrlyoke never merges the branch. Use Managed for
     parallel lanes."
   - **Editor conflict warnings**, styled with `utils/dropdownValidation.ts`:
     - a named preset whose branch is the workflow's own named `worktree`
       branch (the parent run holds that lease, so every lane would fail);
     - two named presets in one catalog with the same branch.
   - **MCP refusals at append time**, rather than at group start: `append_step`
     rejects
     - two named-preset lanes on one branch in an appended parallel group,
     - a named-preset lane joining an active group (`parallelWithCurrent`)
       that already holds the branch, and
     - a named-preset lane on the attached run's own named branch.

     Reuse the preflight's branch-collision helper; don't write a second one.
     A lease held by an unrelated run is left to the existing retryable error.

   - **MCP reporting:** `metadata.worktreePresets` entries gain `mode` and,
     for named, `branch` (additive). The `workflow_status` description says a
     named preset runs one lane at a time and never merges.
   - **Orchestrator template:** use a named preset only for sequential lanes;
     the integration step leaves named lanes' branches alone.

2. **`worktree` can name a preset.** Every authored `worktree` accepts
   `{ use: "<name>" }` as well as its existing forms:
   - the workflow root (including a single-step prompt file, which can
     declare its own `worktreePresets`);
   - an inline definition's root;
   - the settings default (decision 13).

   Root workflow and script step files are **not** on this list. They take a
   `worktree` but can't declare `worktreePresets` (nor `conditions`), and
   decision 4 gives a file no fallback catalog, so a reference there could
   never resolve. Round 1 let the schema accept it; round 2 narrows those two
   root forms back to the non-reference `worktree` forms (v2 is unreleased).

   The reference has no override fields. A worktree has no equivalent of
   `params` or retry prompts, and an override that edits `base` or `setup`
   would be a copy in disguise; Customize (decision 5) is the way to a
   tweaked copy. MCP is unchanged: agents still name presets only through a
   lane's `worktree: { use }`, and a lane still holds a copy.
   - **When it resolves.** References stay references in the workflow and
     working file. They are resolved where the worktree is prepared:
     - run start, for the root;
     - child launch, for a sub-workflow step;
     - the dry run;
     - the panel's Inherit preview.

     Use one pure, webview-safe resolver in `src/types/` that never throws. It
     returns a config or an unresolved result with a reason, as
     `ConditionPresetResolver.ts` does.

   - **Substitution.** A reference has no substitutable fields. The resolved
     copy's `base`, `setup`, `branch` and `directory` are substituted where a
     written worktree's are today.

3. **The workflow step wraps the reference.** Conditions decision 3 let a
   script step name a preset. Worktree has no step-level form, so there is
   nothing extra here. An inline child that references a preset is covered by
   decisions 2 and 4.

4. **Where a reference resolves.** A top-level workflow's root (or a root
   step file's) resolves against its own `worktreePresets`, with no fallback
   to settings or built-ins at run time. A file means the same thing on every
   machine, as in conditions decision 4.

   **An inline child's root `worktree` reference is different: it resolves
   against the catalog of the workflow that contains the inline definition.**
   The parent creates a child's worktree before the child exists. A parent
   catalog entry describes "a worktree I hand to a child"; that is exactly
   what MCP lanes already do with the parent's presets. A child's own
   `worktreePresets` exists for its own agents' lanes (I8 of
   `INLINE_WORKFLOW_DEFINITIONS_PLAN.md`). Single-step inline roots, the most
   common child shape, can't declare a catalog at all. This is the one place
   the rule deliberately differs from conditions, whose step references run
   inside the child and so use the child's map.

   A **file-referenced** child resolves against its own file's catalog: the
   file is self-contained and runs on its own the same way.

   The parent's file and working file keep the reference. The inline
   child's own run file holds the resolved copy, because a child run can't
   see its parent's catalog. This matches how inherited condition references
   reach a child.

   The catalog a parent hands its inline children is its **effective** one.
   Today that is the authored root (`InlineSubWorkflowMaterializer` and the
   child-rebuild path). Once stage 4 seeds `worktreePresets` from settings,
   the lookup must see the seeded map, or a seeded preset would dangle in
   every inline child.

   Dangling references are handled like conditions decision 4:
   - the editor shows the warning border and "Preset 'x' isn't defined in
     this workflow", keeping the value;
   - load warns (`worktree-preset-unresolved`). The dry run shows it as a
     blocker, for the whole run at the root or for one step at an inline
     child, because that run or step really would fail;
   - at run time an unresolvable root reference fails the run before any
     step, in the same phase as a worktree that can't be created, and a
     child's fails that sub-workflow step at launch like any child
     preparation failure. A missing worktree is never silently replaced by
     the plain checkout.

   Copy and Extract never create a dangling reference:
   - **Copy** (a file into an inline definition) always bakes a root
     reference into the resolved config, using the file's own catalog. Copy
     builds the definition without seeing or editing the parent's catalog,
     and a single-step inline root can't declare one, so baking is the only
     form that can never dangle. A reference the file itself can't resolve
     stays as written.
   - **Extract** (an inline definition out to a new file) writes the
     preset into the new file's catalog under its name, or bakes the resolved
     config on a name clash, as conditions Extract does.

5. **Picking a preset writes a reference.** `WorktreeConfigEditor` gets a
   preset source like `ConditionSourceSelect`. Its mode select becomes:
   - **Inherit**, labelled with the settings default's preset when that
     default is a reference, e.g. "Inherit (isolated)" (the root only: an
     inline projection's Inherit is the parent's checkout);
   - **None**;
   - one entry per preset;
   - **Managed** / **Named**.

   With a preset selected, the form is replaced by:
   - a read-only summary: mode, branch, base, setup in monospace, merge and
     keep;
   - **Customize**, which copies the resolved preset into the Managed or Named
     form and switches the select to it;
   - **Edit preset**, which reveals the panel's presets section at that row,
     with a note that the change applies to everything that uses it.

   With no presets, the entries are absent and a muted "No worktree presets"
   hint links to the section. **Set as default** follows the conditions
   follow-up: it's offered for a preset only when settings know that name
   with identical content.

6. **Built-in presets, defined once in code, read-only.** Two to start:
   - `isolated`: `{ mode: managed }`, a fresh branch left for review;
   - `merge-back`: `{ mode: managed, merge: true }`.

   Neither has `setup`: a built-in can't know the project's install command,
   and a template variable can't sit in a built-in. Names are reserved, so
   no library entry can use them. They are deliberately not called `lane`.
   `spec-driven-loop` keeps its own `lane` preset because its setup is
   `{laneSetup}`, and a name clash would put a "Differs from built-in" badge
   on every workflow made from it. Built-ins reach a workflow only by being
   copied in:
   - `_templateMeta.worktreePresets: [isolated]` in a template, where a
     template's own preset of that name wins;
   - being checked as a default (decision 9).

   An unknown name in `_templateMeta.worktreePresets` fails instantiation,
   like conditions. No shipped template lists one at first. The mechanism
   ships for authors' templates, sharing `effectiveTemplateConditions`'
   logic.

7. **Workflows hold copies.** The library and built-ins are where new
   workflows get presets, not what they point at. A workflow's copy is
   editable and only affects that workflow. The panel badges a copy that
   differs from the library or built-in entry of the same name and offers an
   undoable Reset.

8. **Seed like the other defaults.** `populateSettingsDefaults` fills
   `worktreePresets` from `defaults.worktreePresets` only when the source file
   leaves it undefined. A file's own map, even `{}`, wins whole. An inline
   definition's child run isn't seeded; a file child's run is, as with
   conditions.

9. **Named presets in the library and defaults are allowed, with a
   warning.** A named preset can be saved to the library and checked as a
   default. The settings card shows the decision 1 note on its row, and on
   its default checkbox it adds: "Every new workflow gets this worktree. Lanes
   from two workflows can't run in it at the same time." No preset is
   checked by default, built-ins included. Creating branches stays the
   author's opt-in (D14), and a folder that isn't a git repository can't
   create a worktree.

10. **The template dialog.** No change: the conditions plan already orders
    it by `_templateMeta.variables`.

11. **One shared catalog editor, single column.** Extract the generic part of
    `ConditionPresetsEditor` into `components/shared/PresetCatalogEditor.tsx`:
    - the accordion rows, add with a valid and unique name, rename, delete,
      read-only rows with Duplicate;
    - the `renderLeading`/`renderDetails` slots and the `narrow`/wide layout;
    - use counts that gate rename.

    `ConditionPresetsEditor` becomes a thin wrapper with unchanged behavior
    and tests. `WorktreePresetsEditor` is the second:
    - collapsed row: name, a "Managed"/"Named" chip, "Merges" for a merging
      preset, the branch for a named one, the use count, and the setup command
      truncated;
    - expanded row: `WorktreeConfigEditor` limited to Managed/Named (no None,
      Inherit, presets or **Set as default**), plus the named note.

    Generalize the condition helpers listed under Today's state (built-in,
    usage, settings-default and row helpers) rather than writing worktree
    copies of them. Use counts cover authored references (decision 2) across
    the root and inline definitions in the file. MCP lanes are copies and
    don't count. As with conditions, the name is editable only while unused;
    references are never rewritten.

12. **The library is sensitive.** Workspace-scope `worktreePresets` and
    `defaults.worktreePresets` join `SENSITIVE_WORKSPACE_SETTINGS`. They are
    setup commands and directories copied into new workflows and handed to
    agents, which is the same reasoning `worktreeSetupCommand` and
    `worktreeDirectoryPath` already apply to `defaults.worktree`. Library
    edits are per scope, as for conditions: a workspace preset is never
    copied into user settings.

13. **The settings default `worktree` can name a preset** (parity with the
    conditions follow-up). `defaults.worktree` accepts `{ use }` naming a
    built-in or library preset. Unlike `endCondition`, `defaults.worktree`
    is never seeded into the working file: it is a run-start fallback
    (`RunStartView.resolve(authored, ConfigurationUtils.getDefaultWorktree())`
    and the preview/startup callers). So (revised in round 5):
    - the reference is resolved against the settings library plus built-ins
      where the default is read, by one pure helper in `src/types` (the
      worktree counterpart of `resolveDefaultCondition`). Run start,
      previews, the dry run and the panel's Inherit preview all read the
      resolved config;
    - nothing is copied into the run's `worktreePresets`;
    - an unresolvable default fails the run before any step with the
      existing "defaults.worktree: Preset 'x' isn't defined…" message, and
      the dry run shows it as a blocker. It is never replaced by the plain
      checkout;
    - the settings page's worktree default uses the same preset select.

14. **Reset all to default.** It replaces `worktreePresets` with the seeded
    defaults but keeps any preset a reference still uses. Generalize
    `resetConditions`; don't copy it.

## Settings shape

```jsonc
{
  // Library: name -> preset (the workflow schema's managed or named preset
  // form). Built-in names are reserved.
  "worktreePresets": {
    "lane": { "mode": "managed", "merge": true, "setup": "npm ci" },
    "docs": { "mode": "named", "branch": "agent/docs", "setup": "npm ci" },
  },
  "defaults": {
    // Library or built-in names copied into new workflows' `worktreePresets`.
    "worktreePresets": ["lane"],
    // May now name a preset (decision 13).
    "worktree": { "use": "lane" },
  },
}
```

## Schema changes and versions

- **Workflow schema:**
  - extract `$defs/namedWorktreeConfig` from `worktreeConfig`;
  - add `$defs/worktreePreset` (`oneOf` managed or named object form) and
    point `worktreePresets` at it;
  - add `$defs/worktreePresetReference` (`{ use }`, no other keys) to
    `worktreeConfig`'s `oneOf`;
  - rewrite the `worktreePresets` and `worktree` descriptions with
    decisions 1, 2 and 4.

  On its own, the reference is a value an older host can't ignore, which
  would need a bump. **But no new bump is needed: edit v2 in place.** v0.10.0
  (the latest tag) shipped workflow v1 and settings v2. The condition-preset
  work raised `main` to workflow v2 and settings v3, and neither has been in
  a release. Bumping exists so a released ctrlyoke can recognize a file
  written by a newer one, and no released ctrlyoke writes or reads v2 yet.
  This follows the conditions plan's "One bump, edited in place" decision,
  which edited v2 in place across several commits for the same reason.
  `deploy.yml` already serves `ctrlyoke.dev/schema/v2/workflow.json` from
  `main`, so editing it changes a live URL. Every change here only widens
  it, so no file valid against today's v2 becomes invalid. The existing
  1 → 2 migration needs no change: a v1 file can't contain a preset
  reference or a named preset.

- **Settings schema:** likewise edited in place at v3, which is also
  unreleased. `worktreePresets` and `defaults.worktreePresets` are additive,
  and `defaults.worktree` accepting `{ use }` joins the v3 change that made
  `defaults.endCondition` accept a reference. The 2 → 3 identity migration
  stays as is. The library references the workflow schema's
  `$defs/worktreePreset`, and a library name equal to a built-in is a
  validation error.
- **If a release ships before this lands**, v2/v3 are frozen at that point,
  and the reference changes need a real bump (`npm run schema:bump` first,
  with a migration and fixture). Check `git tag` before stage 1.
- **Coverage tests:**
  - In `WorkflowDefaultsSchemaCoverage.test.ts`, remove the `worktreePresets`
    opt-out (now `defaults.worktreePresets`), and fix the stale `conditions`
    reason there while editing it.
  - In the parity guard, move `worktreePresets` from `NOT_AUTHORABLE` into
    `UI_CONTROL_IDS`.

## Stages

### Stage 0: Carry `worktreePresets` through the dashboard

1. `PROMPT_PROPERTIES.WORKTREE_PRESETS` in `WORKFLOW_PROPERTY_KEYS`,
   `WorkflowProperties`, the properties payload, the store and undo/redo.
   The inline projection reads and writes the definition's own map. The
   reset handler leaves it alone until stage 5.
2. Preservation tests: store, payload, undo/redo, inline projection.
   The parity guard move (`NOT_AUTHORABLE` → `UI_CONTROL_IDS`) waits for
   stage 3. The guard requires the registered control id to exist in
   `src/ui/webview-react`, and the first control for this field is stage 3's
   `WorktreePresetsEditor` section.

### Stage 1: Schema (in place at v2), named presets, references

1. The schema edits above, in place at workflow v2 (no bump unless a
   release ships first), then `npm run schema:update`.
2. Named lanes: resolver types, `inlineLaneParts`, `agentLaneParts`,
   `MCP_EDIT_STEP_LANE_GUIDANCE`. The MCP refusals and the `mode`/`branch`
   summary fields (decision 1).
3. The shared reference resolver (decision 2), wired into run start, child
   launch, the dry run and the load warnings. Add the decision 4 scope rules
   and dangling-reference handling.
4. Copy and Extract (decision 4).
5. Built-ins and `_templateMeta.worktreePresets` (decision 6), generalized
   from the conditions code.
6. Tests:
   - named lanes: append, run, edit, switch mode, the three refusals,
     sequential sharing, a lease conflict;
   - shorthands rejected as presets;
   - references: root, inline child (from the parent's catalog), file
     child (from its own);
   - dangling references: load warning, run-start failure, child launch
     failure;
   - Copy/Extract carrying or baking;
   - template instantiation, including an unknown name;
   - a v2 file using today's forms still validates and loads unchanged.
7. Docs: `docs/workflows/sub-workflow-steps.md`, `docs/workflows/worktrees.md`,
   `docs/reference/mcp-tools.md`, the orchestrator template. CHANGELOG under
   **Added**, beside the unreleased condition-preset entries.

### Stage 2: Pick presets in the editors

`WorktreeConfigEditor`'s preset source, summary, Customize and Edit preset
(decision 5), in the panel (root and inline projection). Dangling or
missing-name warnings use the shared dropdown validation styling. Edit
preset and the no-presets hint reveal stage 3's section (see Progress >
Decisions).

### Stage 3: Edit a workflow's presets in the panel

1. Extract `PresetCatalogEditor` and rewrap `ConditionPresetsEditor`
   (decision 11). Its tests must pass unchanged.
2. `WorktreePresetsEditor` in a collapsed "Worktree presets (N)" section
   directly under the Worktree group (control id `settings-worktree-presets`,
   which the parity guard registers in this stage):
   - shown for the root and multi-step inline projections; hidden for a
     single-step inline root;
   - the decision 1 note and conflict warnings;
   - generalized use counts;
   - Edit preset and the no-presets hint reveal it, like
     `revealConditionPresets`;
   - empty state: "Orchestrator agents can queue a step in its own worktree
     only from a preset listed here."

### Stage 4: Settings library and defaults

1. `worktreePresets` and `defaults.worktreePresets` in
   `schemas/settings-schema.json`, `CtrlYokeSettings.ts`, `ConfigurationUtils`
   and `SETTING_PATHS`; sensitive; per-scope edits (decision 12).
2. A "Worktree presets" card on `DefaultsHarnessPage`, next to the worktree
   default:
   - built-ins first, read-only;
   - the default checkbox with the decision 9 named warning;
   - an unknown-name row;
   - the wide list-beside-editor layout.
3. Seeding in `populateSettingsDefaults` (decision 8).
4. `defaults.worktree` names a preset (decision 13), in place at settings v3,
   with the settings page's worktree default using the preset select. The
   settings schema already `$ref`s the workflow `worktreeConfig`, so it has
   accepted `{ use }` since round 1. Until this item lands, a run whose
   default is a reference fails with "defaults.worktree: Preset 'x' isn't
   defined…".
5. The inline-child catalog lookup uses the parent's effective (seeded)
   `worktreePresets` (see decision 4).

### Stage 5: The library in the properties panel

1. The panel lists built-in, library and workflow presets with the
   "included" checkbox and the "Workflow only" label, sharing
   `buildPresetRows`/`togglePresetRow`/`…FromRows` and `PresetRowControls`.
   Panel edits keep the file's key order.
2. The "Differs from built-in/library" badge with undoable Reset; Save to
   library with the User/Workspace scope choice, after the fresh settings
   reload the conditions version does.
3. The "Open library" button, revealing the stage 4 card.
4. Reset all to default reseeds and keeps referenced presets (decision 14).
5. Tests mirroring conditions rounds 5–7, plus a named preset's warnings in
   the card and the panel.

## Progress

### Done

- **Round 1** (reviewed 2026-12-06; `npm test` green: 10860 extension, 5890
  UI):
  - Stage 0, `worktreePresets` carried through the dashboard store,
    payload, undo/redo and inline projection (`c6b1f693f`).
  - Stage 1.1, the schema edited in place at v2: `namedWorktreeConfig`,
    `worktreePreset`, `worktreePresetReference`; types and the
    `isWorktreePresetReference` guard (`46cf06919`).
  - Stage 1.3, the pure resolver in `src/types/WorktreePresetResolver.ts`
    (with a `PresetResolution` shape shared with conditions), wired into run
    start (`RunStartView`), inline and file child launch and rebuild, the
    dry run, load warnings, parallel preflight, group join and Test-run
    placement (`4851b68fa`).
  - Stage 1.2, named presets as MCP lanes: lane shape, edit guidance, the
    three `append_step`/`parallelWithCurrent` refusals sharing
    `worktreeCollisionIssueAmong`, the `mode`/`branch` summary fields, the
    `workflow_status` description and the orchestrator template
    (`d53d95423`). Review cleanup: imports and changelog placement
    (`6a2a5366f`).
- **Round 2** (reviewed 2026-12-06; `npm test` green: 10880 extension, 5890
  UI): stage 1 is complete.
  - Root workflow/script step files' `worktree` narrowed to
    `$defs/worktreeConfigForm` (no `{ use }`) (`5e507579c`).
  - Round 1 test gaps: a named lane end to end, two sequential lanes sharing
    one named worktree, a lease conflict, the `parallelWithCurrent`
    refusals, a nested inline child resolving against the middle
    definition's catalog (`caddfa1d1`). The file-child dangling-reference
    launch failure was already covered.
  - Stage 1.4, Copy/Extract: Extract carries, keeps or bakes through the
    shared `decidePresetCarry` (`src/types/PresetResolution.ts`, also used
    by condition Extract); Copy always bakes (`d6bd19b50`; see decision 4).
  - Stage 1.5, built-ins `isolated` and `merge-back`
    (`src/types/BuiltInWorktreePresets.ts`) and
    `_templateMeta.worktreePresets`, sharing `effectiveTemplatePresets`
    (`src/types/TemplatePresets.ts`) with conditions (`e2eaf890c`).
  - Stage 1.7, docs (`worktrees.md`, `sub-workflow-steps.md`,
    `mcp-tools.md`) and CHANGELOG (`aeec750f9`).
  - Review cleanup: Prettier on three files round 2 left unformatted.
- **Round 3** (reviewed 2026-12-06): stage 2 partly landed.
  - The preset source in `WorktreeConfigEditor` (decision 5): props
    `presets`, `onEditPreset`, `onRevealPresets`, `inheritLabel`; the
    read-only `WorktreePresetSummary`, Customize, the dangling warning, the
    empty-catalog hint, no Set as default on a reference; the select-value
    encoding shared with conditions in `utils/presetSourceValue.ts`
    (`308332766`).
  - Sub-workflow cards, step badges and `InlineWorkflowSummary` resolve a
    referenced child worktree against the containing catalog through
    `classifySubWorkflowWorktreeForDisplay`, and show a missing preset as a
    warning instead of the main checkout (`dc959479f`).
  - The panel wiring step made no changes: it found that the inline
    projection doesn't carry the containing workflow's catalog and gave up.
    Requeued in round 4 with that plumbing spelled out.
  - Review cleanup: the CHANGELOG line folded into the Added reference entry
    (it had landed under Changed with a stray blank line); a redundant alias
    in the editor.

- **Round 4** (reviewed 2026-12-06; `npm test` green): stages 2 and 3 are
  complete.
  - Panel wiring (`1526fd840`): `containingWorktreePresets` on
    `InlineProjectionViewMessage` and in the settings store; one resolver,
    `effectiveWorktreeSelection` in `settingsStore.ts`, for the panel and
    the `WorkflowSwitcher` header; a root-only "Inherit (<name>)" entry while
    the settings default is a reference; docs and CHANGELOG.
  - `PresetCatalogEditor` extracted, `ConditionPresetsEditor` rewrapped with
    its tests unchanged; name helpers in `utils/presetCatalog.ts`
    (`28addc2e9`).
  - `WorktreePresetsEditor`, `countWorktreePresetReferences` (in
    `ConditionPresetUsage.ts`, sharing its traversal) and
    `worktreePresetWarnings` (`src/types/WorktreePresetWarnings.ts`)
    (`ab6edffad`).
  - The "Worktree presets (N)" section (`settings-worktree-presets`),
    `revealWorktreePresets`, Edit preset and the hint at the root, the
    parity guard move, the additive `singleStep` flag on
    `InlineProjectionViewFrame`, docs and CHANGELOG (`a94157c8e`).
  - Review fix: in an inline projection the section counted the
    projection's root reference against its own map and checked conflict
    warning (a) against the unresolved reference. The root reference
    resolves against the containing catalog, so it no longer counts there,
    and warnings use the resolved effective worktree.

- **Round 5** (reviewed 2026-12-06; `npm test` green: 10909 extension, 5937
  UI): stage 4 is complete.
  - Settings library (`507039d6f`): `worktreePresets` and
    `defaults.worktreePresets` in the settings schema (in place at v3,
    built-in names rejected), `SETTING_PATHS`, `ConfigurationUtils`,
    sensitivity, per-scope maps to the webview; generic `seedPresets` and
    `resetPresets` in `src/types/PresetSeeding.ts` replace the
    condition-only helpers; seeding in `populateSettingsDefaults`; coverage
    opt-out removed.
  - Revised decision 13 and stage 4 item 5 (`3ab5977e5`):
    `ConfigurationUtils.getDefaultWorktree()` returns the resolved default
    (`getDefaultWorktreeSetting()` keeps the raw value) through
    `resolveDefaultWorktree` in `src/types/SettingsDefaultWorktree.ts`; the
    shared `SettingsDefaultPresets.ts` backs both kinds' library merge and
    can-save-as-default; the dry run blocks on an unresolvable default;
    `inlineParentRoot` hands inline children the effective (seeded) catalog
    at launch, rebuild, dry run, chain materialization and the projection;
    the panel resolves a reference default and offers Set as default under
    the identical-content rule.
  - The "Worktree presets" settings card and the default's preset select
    on `DefaultsHarnessPage` (`6f99c62fb`), with `PresetDefaultCheckbox` and
    `scopedPresetLibraryAfterEdit` shared for the settings library.
  - Review fix (`b59c66f16`): the docs paragraphs had landed after the
    worktrees page's See also list, twice over; merged into one section.

- **Round 6** (reviewed 2026-12-06; `npm test` green: 10909 extension, 5953
  UI): stage 5 is complete.
  - Generator fix (`b495ae6c4`): `generate-schema-ui-descriptions.mjs`
    collects each schema separately; a settings path that collides with a
    workflow path is stored as `settings:<path>` (today `$schema`,
    `schemaVersion` and `worktreePresets.*`), and any remaining conflict
    throws. The settings card reads `settings:worktreePresets`.
  - Library-row helpers generalized (`e8d0410c3`): `utils/presetRows.ts`
    (`buildPresetRows`, `togglePresetRow`, `workflowPresetsFromRows`),
    `PRESET_ROW_SOURCES`, and `PresetRowControls` taking a
    `PresetLibraryDescriptor`; conditions behavior unchanged.
  - The worktree presets section's library rows (`b494627d8`): include
    checkbox, Workflow only, Differs with undoable Reset, Save to library
    with scope, Open library; Reset all reseeds `worktreePresets` and keeps
    referenced presets; conflict warnings ignore preview rows; docs and
    CHANGELOG.
  - Review cleanup (`ddb5c3cdf`): a redundant single-step check and a
    misplaced comment in the panel.
- **Round 7** (audit, 2026-12-06): every decision, the schema section and
  stages 0–5 checked against the code and tests; no functional gaps. Spec
  closed and moved to `dev/implemented/`.

### Next

Nothing. Optional follow-ups, not required by the spec:

- The `append_step` tool description doesn't mention named presets
  (`workflow_status`'s does, which is where agents read the catalog).
- `PresetDefaultCheckbox` carries the decision 9 named warning only as a
  `title`; the same text is visible beside it in the card's row details,
  but isn't linked with `aria-describedby`.

### Decisions

- No release since v0.10.0 (checked `git tag` on 2026-12-06). Workflow v2
  and settings v3 are still unreleased, so they are edited in place as the
  spec says.
- The parity guard move goes to stage 3, not stage 0. A registered control id
  must exist in the webview source, and the first control for the field ships
  in stage 3 (see Stage 0 item 2).
- Root workflow/script step files can't declare a catalog, so `{ use }` is
  removed from their `worktree` rather than given a fallback (decision 2).
- An inline child's run file holds the resolved copy; the parent's files
  keep the reference (decision 4).
- The dry run reports a dangling reference as a blocker, not a warning
  (decision 4), for the whole run and for an inline child's step.
- Copy bakes instead of carrying into the parent's catalog (round 2): Copy
  never sees or edits the parent's catalog. Decision 4 now says so.
- Until stage 4 there is no settings library, so **Set as default** is not
  offered while the worktree is a preset reference (decision 5's
  identical-content rule needs the library).
- A named lane, like any worktree child, fails at start when the parent's
  checkout is dirty (the existing dirty-parent check), before the lease
  check. This is general worktree behavior, not specific to named presets;
  no change.
- Known lows, left as is: preflight classifies a dangling inline reference
  as the main checkout, so it can miss a merge-into-shared-root conflict.
  The step still fails at launch.
- Edit preset has no interim "open the file at the preset" form (stage 2
  said so until stage 3). A workflow being edited may have no source file
  (a draft or a run copy), and stage 3 is in the same round, so Edit preset
  and the no-presets hint go straight to the panel section.
- An inline projection's Inherit means the parent's checkout (a worktree is
  never inherited), so it gets no preset label. The Inherit label only
  applies at the root, when the settings default is a reference (stage 4).
- Until stage 4, the catalog an inline projection's editor offers is the
  containing workflow's authored map, the same one launch uses today.
- Edit preset and the no-presets hint are hidden in an inline projection
  (round 4): the containing catalog belongs to the parent's view, and going
  up a level is an async host round trip that a reveal would have to
  survive. The docs say to return to the containing workflow.
- The worktree preset reveal state sits beside the condition one in
  `uiStore` rather than being generalized (round 4); fine as is.
- Deleting the last preset in the panel writes `worktreePresets: {}`, which
  blocks settings seeding for that workflow (decision 8: a file's own map,
  even `{}`, wins whole). Same as conditions.
- `defaults.worktree` is a run-start fallback, never seeded into the
  working file, so decision 13 was revised: resolve the reference where the
  default is read; nothing is copied into the run's catalog (round 5).
- The settings key `worktreePresets` is the first top-level name both
  schemas share. `scripts/generate-schema-ui-descriptions.mjs` keys one
  map by path and visits settings first, so `SCHEMA_DESCRIPTIONS
["worktreePresets"]` now holds the settings text and the workflow field's
  description is lost (round 5 review). Fixed in round 6: settings-side
  collisions are keyed `settings:<path>`. That also flipped the bare
  `schemaVersion` and `$schema` keys to the workflow text, which is what
  workflow editors look up by bare path.
- The "Worktree presets (N)" heading counts only the workflow's own presets,
  not the library preview rows inside, matching the docs (round 7).
- The settings default's worktree editor is now the shared
  `WorktreeConfigEditor`; its per-field search ids are empty anchors beside
  the editor rather than one per input (round 5). Acceptable: search
  reveals the editor.
- An inline projection's Reset all reseeds nothing (inline child runs
  aren't seeded, decision 8) and keeps presets that nested inline children
  reference, as conditions do (round 6).
