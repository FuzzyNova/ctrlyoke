# Editable Settings for Running Sub-Workflows Plan

**Status:** Ready to implement (2026-12-18). Design decided with Nathan; code audit done (§3).

Last reviewed against code: 2026-12-18 (pass 9). All work done except the open MCP decision.

**Goal:** a started sub-workflow's settings (harness, model, tools, MCP servers, vars, conditions…)
can be edited while it runs, exactly like a top-level run's. A step that has not executed yet picks
up the change when it executes. The same holds for a change to any ancestor's settings: it reaches
the pending steps of every sub-workflow below it that inherits the key. Inline and file
sub-workflows behave the same.

Motivating case: in a long workflow the user sees that later steps need Playwright, enables it on
the workflow, and every step that has not run yet gets it. That works for a top-level run today,
but not inside a started sub-workflow (locked), and not across one (the child never sees the
parent's change).

Related: `dev/backlog/QUICK_PICKER_IMPROVEMENTS_PLAN.md` ("Sub-workflows") disables the quick
pickers' `Workflow` target in a started sub-workflow only as a stopgap until this plan lands.

## 1. Decisions

1. **The root run file is the single source of truth** for every definition in the run tree. A
   started child's effective definition is a pure function of the root run file, resolved when it
   is read and when each step dispatches. Nothing in a child manifest feeds it.
2. **One settings snapshot per run tree, on the root run.** The global settings the defaults are
   computed from are captured once, when the root run's working file is created, and stored in the
   root run file. There is no per-sub-workflow copy: each level's defaults are _computed_ from the
   snapshot against that level's current authored values, every time the definition is resolved.
   - Global settings changed after the run started are not picked up, matching top-level runs
     today.
   - A sub-workflow launched later in the run uses the run's snapshot, not the settings at its own
     launch (a behavior change, see §7).
3. **Dependent defaults are recomputed for every level that inherits a changed key.** This falls
   out of decision 2 for free: an ancestor switching harness changes every inheriting child's
   defaulted model on the next resolve. No bookkeeping is needed.
4. **An explicit value always wins over a default**, at every level, because defaults are computed
   against the current explicit values and only fill what nothing sets. The overwrite bug (§2.3)
   cannot occur.
5. **Keys locked once used**, the same rules as a running top-level run: `worktree` once the child
   has started (its checkout exists), everything `assertEditableDuringExecution` already locks, a
   file child's `trustedExternalRoots` (phase 5 §5: trust approvals are keyed by the file's
   identity), and the child's display name (it is attempt identity, substituted at dispatch).
6. **Runs started by v0.13.0 are migrated, not carved out.** A run tree without a settings
   snapshot gets one built from what its launch records and root already hold, with the current
   global settings filling only the values nothing recorded (§6.1). After that it behaves exactly
   like a new run, and the frozen-record resolution is deleted.
7. **Every preview path uses the same resolver** as execution, so the properties panel, Dry Run,
   Test run and Extract show what the step will actually run with (fixes the divergences in §3.3).

## 2. Background: why it is locked today

### 2.1 The decision being reversed

`dev/implemented/SUB_WORKFLOW_CHILD_RUNS_PHASE4_DESIGN.md` Q3: "a started child's root settings
(model, harness, vars, conditions). Accepted: refused in phase 4. Only steps and the final step
change." It was a scope cut for the phase that made started children editable, not a technical
requirement. Phase 5 kept it for file children.

File sub-workflows are not special. Since phase 5 a file child is joined like an inline one: its
snapshot lives in the wrapper step's body in the root run file and its steps edit through
`ChildDefinitionTransaction`. Only legacy pre-phase-5 self-contained children are display-only.

### 2.2 How a started child's definition is built today

`rebuildChildChain` (`src/core/orchestration/ChildRunStore.ts:308`) calls `buildChildDefinition`
(`src/core/ChildDefinitionBuilder.ts`) once per level, each from:

1. **The wrapper's body in the root run file** (`wrapperBodyOf`): steps and the child's own
   authored settings. Step edits already rewrite it through `ChildDefinitionTransaction`.
2. **That level's launch record**, `launchContext.definitionInputs` in its manifest
   (`ChildDefinitionInputs`, `src/types/SubWorkflowTypes.ts`), immutable, covered by the anchor's
   `launchContextHash` (sha256 of the whole `launchContext`, `RunDefinitionAnchor.ts:279`):
   - `inherited`: a **frozen** copy of the parent's authored root at launch (inline only). The
     level above's built definition is used only to find the next wrapper, never for settings.
   - `hostVars`: the CLI's `--var` overrides.
   - `settingsDefaults`: `PromptFileLoader.settingsDefaultsFor` at launch, **`Object.assign`ed last,
     overwriting** (`ChildDefinitionBuilder.ts:101`).
   - `displayName`, `wrapperBodyHash`, `builtDefinitionHash`, `builderVersion`: identity and a
     drift warning.

### 2.3 What blocks editing

- **Overwrite.** An edit to a key filled from settings at launch would be written to the body and
  replaced by the recorded default on every rebuild. Phase 4 §4.1 step 6 relies on Q3 for this.
- **Frozen `inherited`.** An ancestor's edit never reaches the rebuilt child.
- **Four independent refusals and gaps** (audit §5): the transaction refuses changes to a child's
  root keys (`changedRootKeys`, `ChildDefinitionTransaction.ts:633`); a root properties edit
  (`updateWorkingFileProperties`) never calls `notifyCommit`; `adoptChildDefinitionCommit`
  (`WorkflowInstanceRegistry.ts:280`) only nudges the root or the addressed child, never other
  descendants; and a running queue's merge adopts steps, groups and `finalStep` only, never root
  keys (`PromptQueue.mergeDiskDefinition`; `adoptDiskDefinition` at `PromptQueue.ts:276` is a no-op
  without `adoptRootOnConflict`).
- Plus the gates: `isInlineRunViewAllowedRequest` (`src/types/DashboardConstants.ts`) admits no
  settings types for `joinedChild`; properties undo is refused in a run-mode frame;
  `WorkflowPropertiesPanel` disables itself when `useIsViewingRunModeFrame()`.

### 2.4 How a top-level run does it (the target behavior)

- Settings defaults are written into the root at creation and tracked in
  `_runtime.settingsDefaultedKeys`; an explicit write unmarks the key.
- A property edit reaches `PromptQueue.updateWorkflowProperty` (`:1531`), which mutates the live
  in-memory root.
- Each step resolves its effective properties at dispatch:
  `WorkflowExecutor.resolveDispatchProperties` (`:3179`) →
  `SettingsPropertyResolver.resolve(prompt, getRunStartWorkflow(context))`, which reads the live
  root through `RunStartView.applyToWorkflow` (memoized by authored value, so an edited field
  re-resolves). Nothing is captured earlier.

So a child gets top-level behavior once its queue's root is the resolved definition and is
re-adopted whenever the resolution changes. The executor needs no change.

## 3. Code audit (2026-12-18)

### 3.1 Readers of `definitionInputs`

Only `buildChildDefinition` and `buildChildLaunch` (`ChildRunStore.ts:229`) read the fields. Every
other consumer goes through `rebuildChildChain` → `readChain` (`:664`, cache key includes each
level's `builtDefinitionHash`) → `readJoined` (`:695`). Those consumers are:

- **Execution:** `WorkingFileManager.readJoinedChild` (`:1129`) and `readVerifiedWorkingFile`
  (`:1076`); `RunContinuationService.readJoinedForClaim` (`:2307`, writes back through
  `writeJoinedChildState`); `WorkflowInstance.loadJoinedChildLaunch` (`:2632`, the in-memory root a
  launched child executes with); `cli.ts:2569` (usage-guard override from the joined file).
- **Mutation:** `ChildDefinitionTransaction.mutate` (`:596`, `:762`: old and new rebuilds,
  `changedRootKeys` guard); `reconcileLaggingChild` (`:872`); `WorkingFileManager.publishChildRun`
  (`:1687`, `:1739–1792`).
- **Display:** run view, output history, status, history inspection, MCP reads and child rows
  (`RunViewPublisher.ts:535`, `:1216`; `OutputHistoryManager.ts:1480`, `:1942`;
  `RunStateWatcher.ts:472`; `RunProgressRollup.ts:281`; `GlobalWorkflowStatusService.ts:474`;
  `WorkflowLineageRepository.ts:1263`; `PromptEditorSupportService.ts:292`;
  `HistoryInspectionCommands.ts:3014`; `StepCommands.ts:94`; `CliSubWorkflowLevels.ts:40`;
  `ChildRunRowReader.ts:379`; `mcp-server.ts:1208`, `:1248`, `:1710`, `:3564`).
- **Save copy / Extract of a run-mode frame:** `WorkflowOrchestrator.ts:5473` →
  `InlineSaveCopy.ts:105`, `:168`, which strips defaults by `_runtime.settingsDefaultedKeys`.
- **Trust or presence only** (unaffected): `assertDirectlyContinuable`,
  `executeContinuationAtAddress` (`:3705`), `SubWorkflowLauncher.startChild` (`:264`),
  `SubWorkflowStepRunner` (`:1371`, `:693`), `ContinueDryRunCommand.ts:94`, `mcp-server.ts:3350`,
  `ChildSnapshotRecorder.parentWrapperPath`, `AddressedPriorContextResolver.ts:237`.
- **Export/import:** `RunBundleExporter.ts:781` path/secret-transforms the manifests (including
  `inherited`); `RunBundleChildImporter.ts:87` re-anchors `launchContext` verbatim.

Since all of them go through `rebuildChildChain`, swapping its resolution swaps it for all of them.
`definitionInputs` is never sent to the webview.

### 3.2 Writers

- `inherited`: `SubWorkflowStepRunner.prepareInlineLaunch` (`:860`) →
  `inheritedParentRootOf(parent queue root)` (`InlineSubWorkflowMaterializer.ts:271`, through
  `authoredWorkingRoot`, which strips the parent's settings-defaulted keys).
- `settingsDefaults`: `WorkflowInstance.loadJoinedChildLaunch` (`:2642`) →
  `PromptFileLoader.settingsDefaultsFor(definition, seedConditions = source === FILE)`
  (`PromptFileLoader.ts:257`) → `populateSettingsDefaults` (`:767`). An inline child does not seed
  the conditions, worktree-preset and step-preset catalogs; a file child does.
- Hashes finalized in `publishChildRun` (`:1781`); manifest written at `:1809`; anchor at `:1927`.

### 3.3 Existing divergences (fixed by decision 7)

| Path                                                                                     | Divergence from a real launch                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inherited-values panel (`InlineInheritedLayer.ts:44` via `InlineProjectionService:2126`) | For a run-mode frame it layers the **live** parent root, while execution uses the frozen `inherited`: the panel can show inherited values the child does not run with. No worktree resolution, no host vars. |
| Projection preview (`materializedPreviewDefinition`, `InlineProjectionService:2187`)     | Same live-root issue; no worktree resolution or host vars.                                                                                                                                                   |
| Test run (`InlineTestRunLauncher.ts:291`, `:488`)                                        | Loads through `loadParsedPromptFile` with `seedConditions = true`, seeding catalogs into an inline child that a real launch does not.                                                                        |
| Dry Run (`ExecutionPreviewService.ts:1188`, `withInlineChildSettingsDefaults`)           | A **different** defaults function: `toolPermissions` computed from `{}` instead of the child's explicit values; conditions from `getDefaultEndCondition()` instead of `seedDefaultCondition`.                |
| `materializeInlineChain` (`InlineChainMaterializer.ts:72`)                               | No host vars; a file level gets no seeded `worktreePresets`, so a grandchild's `worktree: { use }` can resolve differently.                                                                                  |

Other findings to fix on the way:

- `rebuildChildChain` does not catch a throw from `buildChildDefinition` (a missing `inherited`, an
  unresolvable worktree preset), so one bad level throws for the whole chain instead of reporting
  the child as orphaned.
- Bundle import restores native paths only for top-level `LAUNCH_CONTEXT_PATH_FIELDS`, not inside
  `inherited`/`settingsDefaults`, so an imported `inherited` can hold tokenized values. With the
  new design nothing builds from `inherited`; the migration (§6.1) reads recorded
  `settingsDefaults` values, so it must restore native paths in them first.

## 4. Design

### 4.1 The settings snapshot

- `populateSettingsDefaults(explicit, source, seedConditions)` takes a `SettingsDefaultsSource`
  interface instead of calling `ConfigurationUtils` directly. Two implementations: a live one
  (today's reads, used for drafts and top-level loading) and `SnapshotSettingsSource` (reads a
  stored snapshot). The function stays pure.
- The snapshot (`RunSettingsSnapshot`, a `const`-keyed type in `src/types/`) holds exactly what
  `populateSettingsDefaults` reads: the default harness; the model and additional args **for every
  harness in `HARNESS_IDS`** (a child can switch harness); execution mode; default agent and
  skills; resume session; MCP servers; hooks; the condition-preset library plus default
  end/pre-condition settings and default condition presets; worktree presets and their defaults;
  step presets and their defaults; prior context; error behavior; usage guard; tool-permission
  mode, allowed and denied tools. Build it from the same reads in one function, so adding a setting
  to `populateSettingsDefaults` without adding it to the snapshot fails the type check.
- Stored at `_runtime.settingsSnapshot` in the root run file. It is written when the root working
  file is created, from the same settings read that fills the root's defaults (the three
  `settingsDefaultedKeys` sites: `WorkflowInstance.ensureEphemeralWorkingFile` `:5173`,
  `initializeNewWorkflow` `:8680`, and the file-load path in `PromptFileLoader` `:387`), so the
  root's backfill and its children's defaults always agree. The simplest guarantee is to build the
  snapshot first and fill the root's defaults through `SnapshotSettingsSource` over it. A joined
  child's launch (`stageChildRunLaunch`) never captures one. A draft's snapshot travels with it
  when the draft becomes the run (`buildPromotedRunFile`); a continue keeps it; a Re-run
  (`WorkingFileManager.seedNewRun`) copies the source run's, because it also copies the source
  root's backfilled values and `settingsDefaultedKeys`, and root and children must agree. A fresh
  snapshot is captured only where the root's defaults are freshly computed (the three sites
  above).
- It must be covered by the root run file's anchor, so the settings-sourced security values
  (`toolPermissions`, `trustedExternalRoots`, hooks, MCP servers) stay tamper-evident. The anchor
  excludes `_runtime` (`extractRunDefinition`, `src/utils/RunDefinitionAnchor.ts`), so
  `_runtime.settingsSnapshot` is named explicitly: it is part of the anchored definition and
  `restoreTrustedRunDefinition` puts the trusted copy back. Every write that adds or changes it
  (root creation, `buildPromotedRunFile`, `seedNewRun`, the migration) is an anchored write.
  (Round 3 found this was not yet true; round 4 fixes it.)
- The root itself keeps today's backfill. Only children read the snapshot.

### 4.2 The resolver

`resolveChildChain(rootRunFile, address)` replaces the per-level frozen inputs inside
`rebuildChildChain` (an unmigrated tree is migrated first, §6.1):

1. Start from `authoredWorkingRoot(root)` (as the launch does today).
2. For each level on the address: take the wrapper's **current** body; inline levels layer it over
   the level above's resolved authored root (`layerInlineRoot`, `resolveInlineChildWorktree`); file
   levels start from the snapshot body (`buildChildDefinition`'s file arm). Apply host vars.
3. Apply `populateSettingsDefaults(level, SnapshotSettingsSource, seedConditions = source === FILE)`:
   the launch's rule, now applied everywhere. Set `_runtime.settingsDefaultedKeys` from the result
   (Extract and Save copy rely on it).
4. Carry the level's authored (pre-defaults) root down as the next level's parent, matching Q11
   (children inherit authored values, not backfilled ones).

Details:

- **Host vars** come from the root: the names in the root's `_runtime.cliVarNames` and their values
  in the root's `vars`. They are no longer read from each record.
- **Display name** stays from the launch record: it is attempt identity.
- **A level that fails to resolve** makes that child orphaned (`undefined`), not a thrown chain.
- A root with no `_runtime.settingsSnapshot` is migrated (§6.1); the frozen-record path is gone.
- **Explicit-over-default merge is single-sourced.** The root sites merge `populateSettingsDefaults`
  output as `{ ...defaults, ...explicit }` and then take `toolPermissions` and `conditions` from the
  defaults (they are merged objects). The resolver applies the same rule through one shared helper,
  not a copy.
- **One function for every preview.** The inherited-values panel, projection preview, Test run,
  Dry Run and `materializeInlineChain` call the same layering and defaults code (with the live
  settings source for not-yet-started trees and drafts, and the snapshot for started trees).
  Delete `withInlineChildSettingsDefaults` and Test run's own catalog seeding for inline levels.

### 4.3 Launch

`loadJoinedChildLaunch` builds the child from the resolver. The launch record keeps its current
shape: `inherited` and `settingsDefaults` are still written, now as a record of what the resolver
produced at launch, so `history show --child`, bundles and anchors keep working. Nothing builds
from them; only the migration (§6.1) reads `settingsDefaults`. `builtDefinitionHash`,
`wrapperBodyHash` and `builderVersion` stay as launch facts; drop the rebuild drift warning, since
the definition is now expected to change.

### 4.4 Editing a started child's settings

- `updateWorkingFileProperties` with a child address routes to a `ChildDefinitionTransaction`
  that rewrites the wrapper body's root keys (inline: the `workflow` body; file: the snapshot body,
  through `withWrapperBody`), instead of throwing. Same revision precondition, anchored write,
  snapshot and undo as step edits.
- `changedRootKeys` stops refusing root keys, except the locked keys of decision 5, which it
  refuses with a message naming the key.
- `isInlineRunViewAllowedRequest` admits `UPDATE_WORKFLOW_PROPERTY` and its sibling settings
  types, plus properties undo, for `joinedChild`.
- CLI and MCP: the descendant-addressed settings write (`RunContinuationService`, MCP descendant
  arguments) is admitted under the same rules. This is additive.
- Recomputing harness-dependent values on an explicit harness change keeps using the existing
  cascade (`buildHarnessChangeCascade` in the webview); inherited changes need nothing (decision 3).

### 4.5 Live adoption

- **Notify on every settings commit.** A root, ancestor or child settings commit calls
  `notifyCommit` with the changed address. `adoptChildDefinitionCommit` nudges every active
  instance whose address is that address **or below it**, not only the root and the addressed
  child. Step commits keep today's targeting.
- **Merge adopts root keys.** When a running queue adopts a disk definition (MERGE mode,
  `mergeStepsFromDisk`), it also takes the root's settings keys from the resolved definition,
  except the locked keys. For a joined child that resolved definition is the resolver's output, so
  an ancestor's edit becomes the child's in-memory root, and the next step resolves with it through
  the unchanged executor path (§2.4).
- **The same merge fixes the top-level cross-process gap** (audit §4 caveat): today a running
  top-level queue does not adopt a root properties edit written by another process (a CLI edit of
  a VS Code-run workflow, or an MCP write). After this it does. Keep `adoptRootOnConflict`'s
  existing meaning for conflicts.
- The queue's root, the `readJoined` view and `run.json`'s `definitionHash` all come from one
  resolution, so they cannot disagree. A settings change moves `definitionHash` and bumps the
  child's `timelineRevision` once, like a step edit.

### 4.6 Dashboard

- `WorkflowPropertiesPanel` stops disabling for an editable run-mode frame
  (`useIsEditableRunModeFrame`). Locked keys show as read-only with a reason.
- The inherited-values panel for a run-mode frame shows the resolver's layers, which are now what
  the child runs with.
- The quick picker plan's stopgap (a disabled `Workflow` target in a run-mode frame) is removed.

### 4.7 `finalStep` and parallel members

- Every pass of a `finalStep` child shares one wrapper body, so a settings edit through pass N
  applies to later passes, like a step edit. All passes resolve against the same snapshot.
- Parallel members launch from the definition prepared at group preflight. A started member edits
  under the same rules; a member that has not started resolves when it launches.

## 5. Run bundles and imports

- "Imported tree" means a run brought in from another machine with **Import Run…** /
  `ctrlyoke import` (`docs/guide/export-import.md`). It is view-only only when it cannot continue
  (a history-only bundle, a missing base commit, or a patch that does not apply). A continuable
  import works normally; only steps that ran before the import are read-only, including undo.
  Settings editing follows the same rules: allowed in a continuable import, refused in a view-only
  one.
- The snapshot travels in the root run file, which the bundle already exports. Run it through the
  same path and secret transform as the root's backfilled settings (MCP server commands, hook
  paths), on export and import. An imported run therefore continues with the source machine's
  settings, as its root's backfilled values already do today.

## 6. Compatibility

Sub-workflows shipped in v0.13.0 (timeline schema 3, run file schema 4).

- **Run file schema 4 → 5** (`CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_FILE]`, a migration
  entry in `src/utils/FormatMigrations.ts`, which only stamps the version). An older ctrlyoke opens
  a v5 run read-only (`PersistedSchemaGuard`). This is required: an older version would rebuild
  children from the frozen records and silently drop edited settings, including `toolPermissions`.
- Add `_runtime.settingsSnapshot` to the schema with a description, then run
  `npm run schema:update` (it regenerates `docs/reference/run-files.md`).
- `launchContext` keeps its shape; existing anchors still verify byte-for-byte. Migration never
  rewrites a manifest.
- CLI JSON, MCP tools and messages change additively.

### 6.1 Migrating a v0.13.0 run tree

A tree whose root has no `_runtime.settingsSnapshot` already records almost every value the
snapshot needs: the root's settings-defaulted keys (`_runtime.settingsDefaultedKeys` and their
values) were filled from the same settings, and each started child's
`definitionInputs.settingsDefaults` holds the defaults it actually ran with, including the
per-harness model and arguments of every harness a child used.

**Building the snapshot**, for each snapshot field in this order:

1. The root's backfilled value, when the root's key is settings-defaulted. This is the setting as
   it was when the run started, the same rule new runs follow.
2. Otherwise the value a started child recorded for it. A per-harness field (model, additional
   args) is taken from a child whose recorded effective harness is that harness. When two
   children recorded different values (settings changed between their launches), take the
   earliest launch's, again matching "the settings the run started with".
3. Otherwise the current global settings. These are only values no level of the run has used
   yet, which a sub-workflow launched today would also read from current settings, so nothing
   that already ran changes.

Recorded values that came through a bundle import are path-restored first (§3.3).

Limits found in implementation (round 3, accepted):

- The condition, worktree and step preset catalogs and their default-name lists cannot be split
  back out of a recorded merged catalog, so they always come from current settings (rule 3).
- A setting that was unset at launch was dropped by JSON and also comes from current settings.
- An imported tree has no root `settingsDefaultedKeys`, so rule 1 never applies to it.
- A root written before ~58ded89a4 may mark a partly authored `toolPermissions` as defaulted, so
  rule 1 can treat its explicit sub-fields as settings.

**What changes for a migrated run.** Executed steps are untouched. Pending steps resolve through
the live chain, so they pick up ancestor edits made after their sub-workflow launched (the intended
new behavior), and a child launched after a global settings change moves to the run-start value
in the one field where its record disagrees with an earlier one. Both are covered by the
**Changed** entry in §7.

**When it runs.** On the first load of the tree by an instance that may write it (opening the run
in the dashboard, continue, any definition or settings mutation), under the root run file's lock,
as a single anchored write of the root that adds the snapshot and stamps schema 5. The first
resolution of each child then moves its `run.json` `definitionHash` once, and
`reconcileLaggingChild` commits one definition snapshot per child to its timeline. That is the same
work a step edit causes, harmless but expected. Read-only consumers (CLI `history show`, MCP reads,
status) that meet an unmigrated tree build the snapshot in memory with the same function and do
not write.

**Why not in `FormatMigrations.ts`?** Its migrations transform one document. This one also reads
the child manifests and the current settings, so it lives beside the resolver
(`migrateRunSettingsSnapshot`) and `FormatMigrations` only stamps the version.

## 7. User-visible changes

`CHANGELOG.md`, under **Changed** (sub-workflows are released):

- A running sub-workflow's settings can be edited from Workflow Properties, the CLI and MCP; steps
  that have not run yet use the new values. Its worktree, and a file sub-workflow's trusted
  external roots, can't change once it has started.
- Changing a workflow's settings while it runs reaches the pending steps of its running
  sub-workflows that inherit the setting.
- A sub-workflow uses the global settings the run started with, even when it starts later in the
  run. A run started by an earlier version is converted the first time it is opened; its pending
  sub-workflow steps then follow these rules too.
- Under **Fixed**: the inherited values shown for a running sub-workflow are the ones it runs
  with; Dry Run and Test run preview a sub-workflow with the same defaults it runs with; an edit to
  a running workflow's settings written by another process (e.g. the CLI) reaches the running
  workflow and dashboard. (MCP has no top-level settings write; see Decisions.)

Docs: `docs/workflows/sub-workflow-steps.md` (editing a running sub-workflow, what inherits, the
snapshot rule), and the Workflow Properties section of `docs/guide/dashboard.md`.

## 8. Implementation steps

Each step keeps `npm test` green.

1. **Settings source and snapshot, no behavior change.** `SettingsDefaultsSource`,
   `RunSettingsSnapshot`, and `populateSettingsDefaults` over the source. Capture and store the
   snapshot at root creation. Schema field, run-file bump and migration stamp, `schema:update`.
   Unit tests: the snapshot source and the live source give identical defaults for the same
   settings; the snapshot type covers every read.
2. **Resolver and migration.** `resolveChildChain` replaces the frozen-record path in
   `rebuildChildChain`; per-level failure → orphan; host vars from the root.
   `migrateRunSettingsSnapshot` (§6.1) and its call on first writable load.
   `loadJoinedChildLaunch` builds from the resolver and records the result. Tests: for an unedited
   new tree, and for a migrated v0.13.0 fixture whose settings never changed, the resolver's output
   equals what the frozen path built (the equivalence the phase 4 spike proved, §4.4 there).
3. **One preview path.** Move the panel, projection preview, Test run, Dry Run and
   `materializeInlineChain` to the shared layering and defaults; delete
   `withInlineChildSettingsDefaults`. Tests for each divergence in §3.3.
4. **Editing.** The child arm of `updateWorkingFileProperties`, the `changedRootKeys` relaxation
   with locked keys, the router gate, properties undo, CLI and MCP.
5. **Live adoption.** Descendant notification, root-key merge (top level and joined child).
6. **Dashboard.** Panel enablement; drop the quick picker stopgap.
7. **Bundles, docs, changelog.**

## 9. Tests

- Edit a started inline child's and a started file child's harness, model, tools and MCP servers:
  the next pending step runs with them; executed steps are unchanged; `worktree`, the name and a
  file child's `trustedExternalRoots` are refused with the key named.
- A key that was defaulted from settings, then edited explicitly, keeps the edit across rebuild,
  continue and process restart (the overwrite regression).
- `toolPermissions`: an explicit partial object keeps the settings-sourced sub-fields.
- Ancestor change: enable an MCP server (Playwright) on the parent while a child runs; a pending
  child step that inherits it gets it; a child that sets its own does not. Same two levels down.
- Ancestor harness change: an inheriting child's defaulted model and additional args follow the
  new harness; a child with an explicit model keeps it.
- Snapshot: global settings changed mid-run do not affect a child launched afterwards; a Re-run
  keeps the source run's snapshot (like its root's backfilled values); a new working file
  (a fresh draft or file load) takes the new settings.
- Live adoption reaches a child running in this process and, through the watcher, one running in
  another process.
- Top-level: a properties edit written by another process reaches the running queue.
- Undo and redo of a child settings edit; a write against an older revision is refused and
  resynced.
- Migration (v0.13.0 fixture trees):
  - settings unchanged since launch: every child resolves to exactly what it launched with, and
    child settings edits then work;
  - settings changed since launch: values a child recorded win over current settings; a harness no
    level used takes current settings; two children with conflicting records resolve to the
    earliest launch's value;
  - an imported tree's recorded values are path-restored before use;
  - the migration writes only the root (manifests and anchors untouched and still verifying), runs
    once, and a read-only consumer builds the snapshot in memory without writing;
  - a v5 file is read-only for a v4 reader (`PersistedSchemaGuard` test).
- Gate: `isInlineRunViewAllowedRequest` admits the settings types for `joinedChild` only.
- Bundles: the snapshot's paths round-trip through export and import; a continuable import allows
  child settings edits, a view-only one refuses them.
- Previews: panel, Dry Run, Test run and the executed child agree on inherited and defaulted values
  for an inline and a file child.
- Dashboard: `WorkflowPropertiesPanel` is editable in an editable run-mode frame and read-only in a
  read-only one.

## Progress

### Done

- 2026-12-18, pass 1: code audit re-checked against §3/§4.1. Found a third root defaults site
  (`PromptFileLoader` file load, `:387`) and recorded it in §4.1.
- 2026-12-18, round 1 (reviewed in pass 2): §8 step 1, settings source and snapshot
  (d4df8cad4): `SettingsDefaultsSource`, `LiveSettingsSource`/`SnapshotSettingsSource`/
  `captureRunSettingsSnapshot` (`src/core/orchestration/SettingsDefaultsSources.ts`),
  `RunSettingsSnapshot` with `RUN_SETTINGS_SNAPSHOT_FIELDS` (`src/types/RunSettingsSnapshot.ts`).
  All three root sites build the snapshot first and fill the root's defaults through it; carried
  by `buildPromotedRunFile` and `seedNewRun`. Run file schema 4 → 5. The other two round-1 lanes
  produced only empty commits (Codex quit, then the retry started a fresh session; filed as
  `dev/bugs/backlog/end-condition-retry-in-lane-starts-fresh-session.md`) and were re-queued.
- 2026-12-18, round 2 (reviewed in pass 3; full `npm test` green apart from one flake, fixed):
  - §4.5 top-level half (f6301f982): `PromptQueue.mergeDiskDefinition` adopts root keys from a
    disk definition with a **strictly newer** `definitionRevision`, via `adoptDiskRootKeys` in
    `src/core/RootDefinitionAdoption.ts`. `ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION` is the one
    list of non-adoptable root keys (steps, groups, `finalStep`, `_runtime`, revision counters,
    `worktree`, `name`, …); `assertEditableDuringExecution` has no root-key list to reuse.
    Fires `onDidMergeDiskRootProperties` plus a state change. **Nothing subscribes yet** (the
    dashboard push is round 5).
  - §3.3 bundle path restore (8780b6077): `RunBundleReader.withNativeLaunchContextPaths` restores
    native paths inside `definitionInputs.inherited`/`settingsDefaults` before the importer
    re-anchors. Changelog entry reworded in review.
  - §8 step 2 part 1, the resolver (30c16e95a): pure `src/core/ChildDefinitionResolver.ts`
    (`resolveChildLevel`, `resolveChildChain`, `hostVarsOf`); `src/core/SettingsDefaults.ts`
    single-sources `populateSettingsDefaults` and the explicit-over-default rule
    (`mergeSettingsDefaults`, used by the root sites and the resolver);
    `ChildDefinitionBuilder.buildChildDefinitionBase` shared by both paths. `rebuildChildChain`
    resolves through it for snapshot roots, keeps the frozen path for snapshot-less ones, and a
    level that throws orphans the child (one warning). Drift warning and `RebuildWarningLog`
    removed. `loadJoinedChildLaunch` launches through `resolveChildLaunch` for snapshot roots; a
    child **of the root** inherits from the root run file on disk (the root queue's in-memory copy
    has no `settingsDefaultedKeys`, so it leaked backfilled values as authored, against Q11).
  - Review fixes (58ded89a4): the file-load root site marked a partially authored
    `toolPermissions`/`conditions` as settings-defaulted, so children did not inherit the root's
    explicit tool rules and Extract dropped them; it now uses `mergeSettingsDefaults`'s
    `defaultedKeys`. Fixed a race in the usage-guard fail-fast group test that hung under load.

- 2026-12-18, round 3 (reviewed in pass 4; full `npm test` green: 11889 extension, 6986 UI,
  packaging):
  - §8 step 2 part 2, migration (8351368dc): pure `migrateRunSettingsSnapshot`
    (`src/core/RunSettingsSnapshotMigration.ts`, mapped type over every snapshot field) and the
    writer `src/core/orchestration/RunSettingsSnapshotMigrator.ts` (`ensureRunSettingsSnapshot`,
    `migrateRootUnderLock`), called from `PromptFileLoader.reloadFromWorkingFile`,
    `readRootDefinitionForChildWrite` and `loadJoinedChildLaunch`; `ChildRunStore.readRoot` and
    child publication build it in memory. v0.13.0 fixture under
    `src/test/fixtures/run-trees/v0.13.0/`. `buildChildLaunch` and the snapshot-less branches are
    gone; `loadJoinedChildLaunch` takes the inherited root from the on-disk chain at every depth.
    Limits it found are now recorded in §6.1. **It found the snapshot is not anchored** (§4.1
    corrected; round 4 fixes it). `buildChildDefinition` survives only for
    `InlineChainMaterializer`.
  - §8 step 3, one preview path: **mostly not done.** The lane was cancelled and the redo
    (gpt-6.1-terra) committed only host vars in `materializeInlineChain` (e420c0589) before
    quitting. Re-queued in round 4.

- 2026-12-18, round 4 (reviewed in pass 5; three lanes, all merged cleanly; full `npm test`
  green: 11903 extension, 6986 UI, packaging):
  - §4.1 anchor (275f70f03): `extractRunDefinition` keeps the root's `_runtime.settingsSnapshot`
    under the anchored definition's own `_runtime`; diff reports `_runtime.settingsSnapshot`;
    `restoreTrustedRunDefinition` restores it. All snapshot writers were already anchored writes;
    the migrator now passes anchor options and keeps `definitionRevision`. A snapshot the anchor
    does not cover (earlier builds of this branch) is never believed:
    `isUnanchoredSettingsSnapshotOnly` lets `ensureRunSettingsSnapshot` restore and re-migrate in
    one anchored write. Known gap: a child write reaching `readRootDefinitionForChildWrite` before
    any writable load repaired such a root is refused as untrusted (branch-only roots; accepted).
  - §8 step 3 one preview path (92896c649): `applyLevelSettingsDefaults` (ChildDefinitionResolver)
    and `settingsSourceForTree` (SettingsDefaultsSources) are the single defaults step and source
    choice; panel and projection preview apply host vars and worktree resolution; Dry Run fills
    the child's defaults through them (`withInlineChildSettingsDefaults` deleted); inline Test
    run no longer seeds catalogs (`seedsCatalogs`); `materializeInlineChain` resolves a file
    level's catalogs; `buildChildDefinition` deleted. CHANGELOG **Fixed** entry added. Inline
    levels in `materializeInlineChain` still go through `materializeInlineSubWorkflow` (no catalog
    difference). Minor: Dry Run now labels a child's settings-defaulted values with the workflow
    source instead of settings (it strips `_runtime.settingsDefaultedKeys`); fix in round 6.
  - §8 step 4 backend (84a7bc9bc): `lockedStartedChildRootKeys(kind)` (on top of
    `ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION`, plus `trustedExternalRoots` for file children);
    the transaction accepts any `WORKFLOW_PAYLOAD_PROPERTY_KEYS` root edit and refuses locked and
    unknown keys by name; `WorkingFileManager.updateChildPropertiesAtRun` and the child arm of
    `updateWorkingFileProperties` (returns `previousProperties` for undo);
    `RunContinuationService.updateChildPropertiesAtRun`. CLI `continue --child`/`append --child`
    property overrides now persist into the child's wrapper (docs updated; CHANGELOG pending,
    round 6). MCP: see the open question under Decisions.

- 2026-12-18, round 5 (reviewed in pass 6; two lanes, both merged cleanly; full `npm test`
  green: 11914 extension, 6990 UI, packaging):
  - §4.5 live adoption (de29c6290): root property commits (`updateWorkingFileProperties` and
    the static `updatePropertiesAtRun`) call `notifyCommit` after the operation queue;
    `adoptsCommittedDefinition` (WorkflowInstanceRegistry) nudges the root, the committed run
    and every run below it (`isRunAddressWithin`). A joined child's queue merges with its own
    locked set (`setLockedRootKeys`, set by `readJoinedChild`); `lockedStartedChildRootKeys`
    moved to `RootDefinitionAdoption.ts`. The registry relays `onDidMergeDiskRootProperties` to
    the host's `rootPropertiesAdopted` → `invalidateRunViewProperties` (top level) and
    `refreshInlineProjections`. Cross-process needed no new code: a joined child's watcher
    already watches the root run file. Tests cover MCP-server and harness inheritance two levels
    down, explicit child values kept, and a simulated other-process write. Untested: the
    orchestrator's `rootPropertiesAdopted` wiring itself.
  - §4.4 dashboard gate + §4.6 panel (ef5801640): `JOINED_CHILD_RUN_VIEW_MUTATION_TYPES` admits
    `UPDATE_WORKFLOW_PROPERTY(IES)` (name still refused); `updateWorkingFileProperties` in the
    orchestrator routes a joined-child frame through `InlineProjectionService.applyJoinedProperties`
    to the live child instance or `WorkingFileManager.updateChildPropertiesAtRun`; the panel shows
    the wrapper's **authored** settings (`ChildRunStore.readJoined(..., { includeAuthoredDefinition })`),
    and undo/redo carries `previousWorkflowProperties`. Locked keys are read-only with a reason.
    Deferred: the Step Presets editor's `SET_WORKFLOW_STEP_PRESET` is still refused in a joined
    frame, and `INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE` still says a sub-workflow run's
    settings "can't be changed here" (now wrong; round 6).

- 2026-12-18, round 6 (reviewed in pass 7; three lanes, all merged cleanly; full `npm test`
  green: 11920 extension, 6991 UI, packaging):
  - §5 bundles (720f61a20, tests only): the snapshot already went through `mapJsonStrings`
    (path tokens, secret redaction) on export, came back native and anchored on import; a
    v0.13.0-era import was already covered in `RunSettingsSnapshotMigrator.test.ts`. **Found:**
    nothing refuses a settings (or step) edit on a view-only import explicitly; the history-only
    case is refused only because the root has no wrapper body, and a view-only import that does
    carry a runtime (missing base commit, failed patch) would accept edits. Round 7 adds the guard.
  - §7 docs and CHANGELOG (f9f4b180e): **Added** (MCP `edit_step` `index: "workflow"`, own bullet),
    three **Changed**, one **Fixed**; new `docs/workflows/sub-workflow-steps.md#editing-running-settings`
    section; dashboard and properties-panel pages; quick picker plan's stopgap removed. Review fix
    (pass 7): the **Fixed** entry said "CLI or MCP edit" of a top-level run, but MCP has no
    top-level settings write; now "such as one from the CLI".
  - Small fixes (54a2d1628): Dry Run labels a child's settings-defaulted values as defaults
    (`ExecutionPreviewServiceOptions.settingsDefaultedKeys`); `INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE`
    reworded; Step presets section read-only in a run-mode frame (the editor's
    `SET_WORKFLOW_STEP_PRESET` path re-expands linked steps, which `applyJoinedProperties` lacks);
    `WorkflowOrchestratorAdoptedProperties.test.ts` covers the adoption push. Minor, accepted:
    the panel's "Reset all" still writes `stepPresets` through `UPDATE_WORKFLOW_PROPERTIES`, which
    a joined frame admits (an ordinary key, harmless).
  - Pass 7 §9 audit: every bullet has coverage, but several only partly (see round 7). Dry Run
    never expands a **file** sub-workflow's steps (pre-existing; it shows only the wrapper entry),
    so it shows no file-child values that could diverge; accepted, not part of decision 7.

- 2026-12-18, round 7 (reviewed in pass 8; two lanes, both merged cleanly; full `npm test`
  green: 11933 extension, 6991 UI, packaging):
  - View-only import guard (2c44cb172): `assertRunNotImportedViewOnly` (RunContinuationService,
    shared with `assertRunHasWorkToContinue`), called in `WorkingFileManager.mutateRunDefinition`,
    RunContinuationService's edit/remove/reorder/append paths and `ChildDefinitionTransaction.mutate`
    (root file decides for the tree). The dashboard has no `viewOnly` notion; a refused edit
    surfaces through the existing failure path. Review fix (pass 8): CHANGELOG **Fixed** entry
    (view-only import shipped long before v0.13.0).
  - §9 test gaps (a0dcc2906, tests only, no bugs found): all eight covered, file and inline child
    harness/model/tools/MCP edits reaching the pending step and not the executed one, continue +
    reload survival, transaction edit on a migrated tree, stale-revision resync, live
    `additionalArgs`, child edit from another process (watcher simulated via
    `adoptDiskDefinition`, as before), snapshot after a settings change, MCP harness + refusals.
  - Pass 8 whole-spec audit (subagent, verified): every requirement in §1, §4–§7 met except the
    two gaps queued as round 8, plus the open MCP decision. Stale `FormatMigrations` comment
    fixed in review.

- 2026-12-18, round 8 (reviewed in pass 9; two sequential steps; full `npm test` green: 11937
  extension, 6993 UI, packaging):
  - Rewind guard (3851de5b1): `beginPendingRewind` calls `assertRunNotImportedViewOnly` under
    the lock before writing; tests in `RunBundleChildren.test.ts` (view-only refused with the
    file bytes unchanged, continuable accepted). The step found no other unguarded user-initiated
    run-file rewrite.
  - Panel snapshot defaults (0aa95402b): `InlineProjectionService.inheritedSettingsDefaults`
    (shares `resolveInnermostLevel` with `materializedPreviewDefinition`, reuses
    `applyLevelSettingsDefaults`) sends `InlineProjectionSettingsDefaults` (the innermost level's
    defaulted values for `INLINE_SETTINGS_DEFAULT_KEYS`, plus the snapshot's per-harness model and
    args) beside `inheritedLayer`, only when the base run holds a snapshot. `settingsStore`'s
    effective getters read it before `globalSettings`. Carried beside the layer, not inside it,
    because the store iterates the layer's keys. Accepted limits: `secrets` and `worktree` still
    fall back to live settings in the store (`worktree` is not inherited; a defaulted `secrets` is
    rare); no dedicated test of the panel's "from settings" label for a snapshot value.

### Next

- Nothing left but the MCP decision below. Once Nathan answers: apply it (option 2 or 3 is one
  small step), then mark this plan complete and `git mv` it to `dev/implemented/`. If he picks
  option 1, mark it complete with no code change.

### Decisions

- **Open question for Nathan: the MCP child-settings write.** §4.4 assumed MCP already had a
  workflow-settings write to extend to descendants; it has none (MCP edits steps only). Round 4
  added one anyway: `edit_step` with `index: "workflow"` and `run.child`, limited to `harness` and
  `model` (`MCP_CHILD_SETTINGS_INDEX`, `handleChildSettingsEdit`). It works only for a child,
  not the root, which is an odd public surface. Options: (1) keep it as is; (2) widen it to the
  root too (`run` omitted) so agents can switch the workflow's default harness/model; (3) remove
  it and leave MCP out of this plan. Until you answer, it stays (unreleased, so removal is cheap
  before a tag). My recommendation is (2) or (3), not (1).
- **Re-run keeps the source run's snapshot** (§4.1, §9). `seedNewRun` copies the source root's
  backfilled values and `settingsDefaultedKeys` verbatim, so a fresh snapshot would split root and
  children. **Confirmed by Nathan (2026-12-18).**
- Root-key adoption on merge requires a strictly newer disk revision, so an unflushed local edit
  is never overwritten. `vars` is adopted (otherwise the queue's next flush would write stale vars
  back over another process's edit).
- **Stop using gpt-6.1-terra (Nathan, 2026-12-18).** It quit early again in round 3 ("I did not
  complete the implementation… made no code or test changes"). Codex work goes to gpt-6.2-sol or
  gpt-6-luna; heavy work goes to Claude Code.
- The snapshot is anchored by naming `_runtime.settingsSnapshot` in the anchored definition, not
  by moving it out of `_runtime`, so the schema location and readers stay as they are. Roots
  anchored before that change only exist on this unreleased branch; they need to keep loading,
  not a compatibility path.
- Harness choice: in round 1, both Codex (gpt-6.1-terra) lanes gave up on their own after a few
  reads, about 16 s in ("I couldn't complete the implementation in this turn… did not make or
  commit any changes"). It wasn't a question or a plan, and nothing failed. A Codex prompt that
  opens with an explicit "finish and commit in this turn" worked in round 2, and round 3 keeps
  that wording on its Codex lane. The first-attempt text could only be read from the child's
  `events.jsonl`; `read_output` cannot show earlier attempts
  (`dev/bugs/backlog/read-output-cannot-show-earlier-retry-attempts.md`).
  The workflow is paused after pass 3 while Nathan fixes the retry-session bug.
