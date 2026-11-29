# Inline Workflow Definitions Plan

**Status:** Design agreed (2026-11-29). Nothing implemented. The decisions are listed under
[Decisions](#decisions).

Last reviewed against code: 2026-11-29. This revisits the sub-workflow step from
[`WORKFLOW_STEP_PLAN.md`](../implemented/WORKFLOW_STEP_PLAN.md), mainly D13 (inline
single-step definitions), the D14 lane storage shape, and the Dashboard → Editor section.
Sub-workflow steps are **not in a release yet**: `v0.10.0` (the latest tag) has no
`subWorkflowStep` in `schemas/workflow-schema.json`, and every sub-workflow CHANGELOG entry is
under `## [Unreleased]`. Until the next release, the design can change with no compatibility path.

## Goal

A sub-workflow step picks its workflow in one of two ways:

1. **File**: a workflow file path. Unchanged.
2. **Inline**: a **full workflow definition** inside the parent: several steps, a `finalStep`,
   `parallel` groups, and every workflow-level property. It can contain its own sub-workflow
   steps, inline ones included, nested to any depth. An inline workflow starts blank or as a
   **copy of an existing workflow** in the project.

In the dashboard, an inline step offers only an **Edit inline workflow** button. It switches the
whole dashboard to the inline workflow, with a way back to the parent, and the same editing
works one level further down. The step editor never edits a prompt or script directly in
Workflow mode, which removes the clutter of the current editor (see
[The step editor after this change](#the-step-editor-after-this-change)).

## Is it possible?

Yes. The runtime is mostly ready; the dashboard's editing model is the real work.

- **Runtime.** An inline child is already _materialized_ into a standalone definition and
  loaded through `loadFromMemoryOrThrow`, which gives it its own lineage and a run file that
  never re-reads the parent (`src/utils/InlineSubWorkflowMaterializer.ts`). A multi-step
  definition goes down the same path. Today's materializer just wraps one step into
  `steps: [childStep]`; it would instead overlay the inline root on the parent's inherited root.
- **Nesting.** A grandchild is materialized by its child at the child's own runtime, from the
  child's run file. Nesting therefore falls out of the existing design; no code walks the tree
  at launch.
- **Schema.** Ajv handles a recursive `$ref`. The generators that walk the schema are the risk
  (see [Schema](#schema)).
- **Dashboard.** Every editor surface addresses a `WorkflowViewAddress`, which is a lineage's
  draft or one of its runs. An inline definition is a subtree of another definition, so it has
  no address. That is the main design problem (see [Editing](#editing-an-inline-workflow-in-the-dashboard)).

## Schema

### Inline = anything a workflow file may hold

Define `$defs/workflowDefinition` as the root's arms (multi-step, single-step prompt root,
`rootScriptStep`, `rootWorkflowStep`). Point the root and the inline form at it. Then:

- **Today's inline shape stays valid.** `{ prompt, harness, worktree }` is a single-step prompt
  root. Lanes queued by MCP `append_step` (D14) and authored single-step lanes keep parsing
  with no special arm.
- **Recursion comes free.** `steps[]` holds `subWorkflowStep`, whose `workflow` holds
  `workflowDefinition`.
- **Excluded inline:** `$schema`, `schemaVersion`, `_templateMeta`, and `_runtime` (as today).
  `schemaVersion` belongs to the file, so an inline definition is always the enclosing file's
  version.

- **Workflow-only keys:** inline accepts `worktreePresets` and `conditions` (I2), so a nested
  orchestrator works like a top-level one: its own MCP agents queue lanes from its own presets.
  Inline **rejects** `trustedExternalRoots` and always inherits the parent's effective set.
  Approval is keyed to the authored file's identity, and trust should stay a property of the file
  the user approved, not of a subtree inside it.

`workflow` stays a `oneOf` of a string (a file path) and a `workflowDefinition` object (inline).
Copying an existing workflow produces an ordinary inline definition, so it needs no schema form.

### Generated-artifact risk

`scripts/generate-schema-docs.mjs` inlines every `$ref` that does not point at a documented
section (`:526`). A self-referencing `workflowDefinition` would inline forever unless it is
made a documented section. Check the same thing in `WorkflowSchemaOutline.ts` generation,
`SchemaDescriptions.ts`, completions (`getValidKeysAtPointer`, R15's per-type arm lookup), and
`VarSubstitutionPolicy.test.ts`, which walks schema locations.

## Inheritance (replaces D11/D13 for inline)

Keep D13's "inline behaves like part of the parent" rule and extend it to a whole definition.
The effective layers for an inline child's step, highest first:

1. the inline step's own keys;
2. the inline definition's root keys;
3. the parent's materialized root (`INLINE_INHERITED_EXECUTION_KEYS`);
4. settings defaults.

- **Variables (I1):** the parent's authored vars, overlaid by the inline `vars`, then the host
  overrides (`--var`, dashboard run-time overrides) on top. A host override beats every
  authored default at every depth, exactly as for file children (D11). An inline `vars` entry
  only overrides the parent's authored default.
- **Run-scoped keys** (`sessionId`, `resumeSession`, relative `priorContext`, and
  `priorContext: { parent }`, I9) are still never inherited from the parent root, as the
  materializer does today. On the parent's root, `{ parent }` means the parent's own parent, so
  inheriting it would point the child two levels up. Inside the inline definition these keys are
  now legitimate: step 3 may resume step 2's session or read `$previous`.
- File children keep D11: nothing is inherited except the execution root and `--var`.

## Validation

D13's boundary validation rejects `$previous`, `$step:`, numeric `sessionId` and relative
`priorContext` anywhere in an inline step. With a multi-step definition, replace it with
**validate the inline definition as a workflow in its own right**: step numbers are local to
it, and existing range checks reject a reference before its step 1. Recurse into nested inline
definitions. A parent's `$step:N` that names the inline step still means the child's full
output (D12). Full output from a multi-step child can be large, so `:summary` matters more.
Reading the parent's output from inside the child is the explicit `$parent:` form (I9, below).

Cycle detection (D10) needs care:

- an inline tree cannot cycle on its own (it is finite in the file);
- a **file** reference inside an inline definition is still caught. `ancestorPathsForChild`
  (`WorkflowExecutor.ts:4191`) keeps the parent's path in the chain for an inline child and
  appends nothing, so a nested file that names the outer file is found.

Because Link is rejected (I6), no key-based ancestry is needed; the chain stays file-based.

## Reading the parent's output: `$parent:` references (I9)

The two existing directions keep working: an inline workflow's steps reference each other
locally, and a parent's `$step:N` naming the workflow step gets the child's full output (D12).
What was missing is the third: a child reading its **parent's** earlier output. For single-step
lanes that was Not In Scope (`WORKFLOW_STEP_PLAN.md`). With full inline workflows it is the
common case ("step 1 plans; step 2 is an inline 'implement' workflow"), and before I9 there was
no way to name "this parent run" at all.

**Syntax.** A `parent:` scope in front of the existing kinds, with the same `:summary` detail
and range grammar:

| Token                                       | Means                                                                      |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `$parent:previous`, `$parent:previous:N`    | the parent's last 1 or N outputs before this workflow step                 |
| `$parent:step:N,M,A-B`                      | those parent steps (parent numbering, 1-based)                             |
| `$parent:all`                               | every parent step before this workflow step                                |
| `$parent:finalStep`, `$parent:allFinalStep` | the parent's final-step output, for a child launched by a later queue pass |
| `…:summary` after the kind                  | the bounded excerpt, as for local references                               |

Plus a `priorContext` object form, `{ parent: <any existing selector> }` (e.g.
`{ parent: previous }`, `{ parent: [1, 3] }`), so a workflow-level `priorContext` can pull the
parent's output into every step.

**Resolution.** It is lazy, at the child's dispatch. The child follows its run's `parentRun`
(D7) to the parent run and reads that run's timeline through the resolver live injection already
uses (`RunOutputResolver`, via the same path as `AddressedPriorContextResolver`). The parent is
blocked on this step, so its output before the step is stable. Each level reads only its own
parent. A grandchild that needs the grandparent's output gets it through an intermediate step
that references it.

**Boundaries:**

- "Before this workflow step" is the parent's view at the step that launched the child. For a
  parallel-group lane it is the group's start boundary, so a lane never sees its siblings, the
  same rule as `read_output` (cleanup 8).
- `$parent:step:N` at or after the launching step is a validation error when the parent is known
  (inline). For a file child it can only be checked at dispatch, where it fails the step.
- **Sessions never cross**: no `sessionId`/`resumeSession` form addresses a parent session.
- A local `$previous` in an inline workflow's first step stays a validation error. Its message
  now suggests `$parent:previous`.

**Scope: inline and file children alike.** Resolution needs only `parentRun`, which every child
has, and allowing it in files keeps **Extract to file** lossless. A run with no parent (a file
run on its own) fails a step that uses `$parent:` at dispatch, with "this workflow was not started
by a parent workflow". It does not silently inject nothing. `ctrlyoke validate` warns (not errors)
on `$parent:` in a root file, since the file may only ever be run as a child.

**Test run (I4).** A test run has no `parentRun`. When the inline view was opened from a parent
**run**, the test run records that run as its reference parent (`testRunOf` plus the parent
`runRef`) and resolves `$parent:` against it. When it was opened from a parent **draft**, nothing
has run yet. The Test run button then warns up front that steps using `$parent:` will fail, and
they fail like a parentless run's.

**Touchpoints.**

- `FileReferenceParser`'s single inline prior-context parser (`parseInlinePriorContextRefs`) and
  token grammar, which also drive the editor's chips, lint and completions.
- `maskCodeRanges` already masks `$`, so fenced and inline-code `$parent:` stays literal.
- The `PriorContext` type and schema gain the `{ parent }` arm with its own `isParentPriorContext`
  guard. It is another object form, so never discriminate it with `typeof … === "object"`
  (types-core rule).
- Prior-context preview and token counts in the dashboard. They resolve against the parent run
  being viewed, else show "resolved from the parent run when it runs".
- Dry Run (I3) shows the tokens unresolved, with that same note.
- MCP is unchanged: `read_output` still reads only the attached run and its descendants, never
  upward. `$parent:` is author-written, so it does not widen what an agent can reach.

## Existing workflow: copy into inline

Picking an existing workflow copies its current definition into the step as an inline
definition: the lineage's `latestRunRef` run file, else its draft, with `_runtime` stripped.
After that it is just an inline workflow:

- it is portable: committed files, CI and other clones all work;
- it needs no new schema form, no key-based cycle detection, and no launch-time resolution;
- the source's runner lock and history are never touched, so "what if the source is running?"
  doesn't arise;
- later edits to the source don't flow in until the user asks.

**Refresh from source (I6).** A copied inline workflow remembers where it came from and offers
**Refresh from <source>**, which replaces the inline definition with the source's current one.
It is an ordinary definition edit, so it is undoable and goes through the normal write path.
The source's key is **not** written into the authored definition. Record it in the parent
lineage's descriptor, keyed by the step's `stepId`, for the same reason Link was rejected: a
user-state key in a committed file means nothing on another machine. The action is therefore
unavailable once the workflow is re-opened from a saved file or on another machine, and when
the source lineage no longer exists.

**Link (rejected, I6).** Storing a lineage key and snapshotting the source at each launch was
considered and rejected:

- **Portability.** Lineages live in the user state home (`<stateHome>/projects/<slug>-<hash>/`),
  not the repo. A committed workflow that links a key fails in CI, on another machine, and for
  every other contributor.
- **Reuse is already covered.** "Extract to file…" turns an inline workflow into a file that
  any number of parents can reference, portably. A file is the shareable unit; a lineage is
  personal history.

## Child-run identity: one child lineage per parent step

Today every launch loads its source fresh and creates a **new lineage**
(`PromptFileLoader.ts:241` → `createLineage`, `WorkflowLineageRepository.ts:133`). So a parent
re-run creates new child lineages, each at run 1, and history ends up spread across many
single-run lineages. This applies to both sources.

**Decision (I5):** key the child lineage by **(parent `workflowKey`, the step's `stepId` or the
`finalStep`)** and reuse it across parent runs, for File and Inline children alike. "Step 3 of
Release" then has one history whatever its source, and the dropdown nesting has one rule. The
same file run from two different parents gets two histories; that is intended, because each
parent's use of it is a separate context. `createLineage` already supports reuse through
`existingWorkflowKey` (used by `CommitMessageGenerator`).

- Record the link on the child descriptor (`parentLineage: { workflowKey, stepId | finalStep }`).
  The per-run `parentRun` (D7) stays as the exact run link.
- Child run numbers are the child lineage's own. Label them by parent run ("from run 7 of
  <parent>"); don't force the numbers to match, since a parent run that never reaches the step
  would put them out of step.
- Runner lock: one child lineage runs one run at a time. The parent's own lock already rules out
  two parent runs at once. One edge case: someone manually continues an old child run while a
  newer parent run reaches the step. That must fail the step cleanly (as `onFail`), not hang.
- Parallel lanes and agent-appended lanes each have their own `stepId`, so each gets its own
  lineage, same as now.
- The child descriptor's name follows the latest definition (step name, else
  `<parent> · step N`).

## Where children appear

Two different surfaces are involved:

- **The workflow dropdown** (`WorkflowSwitcher`, fed by `RecentWorkflowCatalog` /
  `WorkspaceSessionManager`). Recommend **hiding child lineages from the top level** and
  reaching them through the parent: the step row's existing "Open run →", plus a nested
  disclosure under the parent's row in the run panel. `isSystemGenerated` is close to this but
  means something else (internal lineages such as commit-message runs), so use the new
  `parentLineage` field to filter instead.
- **`WorkflowRunSelector.ts`** is the typed-text selector behind CLI `history --workflow` and
  `priorContext: { workflow, run }`, not the dropdown. Keep exact **keys** working for child
  lineages, so `priorContext` and `ctrlyoke history` can still address a child run. Exclude
  child lineages from **name/slug** matching (`selectorNamesLineage`), or require a qualified
  `Parent › Child` form. Otherwise every common step name ("Build", "Tests") turns ordinary
  name lookups into `AMBIGUOUS`. Projection lineages (next section) are excluded from both.

## Editing an inline workflow in the dashboard

Every definition mutation assumes "the definition is a whole working file": `PromptQueue`
(top-level steps only), `WorkingFileManager` `*AtRun`, revision checks, undo/redo, property
sync (`DashboardSettingsSync`), execution preview, completions and step numbering, and the
Run/Re-run header. Three ways to address a subtree:

| Option                            | Idea                                                                                                                                                                                                                             | Verdict                                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A. Path-addressed mutations       | Add `inlinePath: StepId[]` to the address; every handler applies its edit at that path inside the parent's working file.                                                                                                         | Most direct, but touches every mutation handler, `PromptQueue`, the revision model and undo. Very large.                  |
| B. Client-only projection         | The webview edits the inline definition in a local store and writes the whole object back as one step update.                                                                                                                    | Most dashboard features are backend-driven (queue, step IDs, preview, completions, properties), so this forks the editor. |
| **C. Backend projection lineage** | Opening an inline step materializes a hidden draft lineage holding the inline definition **as authored**. The dashboard switches to it like any workflow, and every definition write to it is written back into the parent step. | **Recommended.** Every existing editor works unchanged, and nesting is a projection of a projection.                      |

Option C details and risks:

- **Write-back** goes through the parent's normal step-update path (`mergeWorkflowStepUpdate`,
  `updateStepAtRun` for a run) with the parent's `definitionRevision`. If the parent changed
  elsewhere, the write is rejected and the projection reloads from the parent. Strip `_runtime`
  (and step IDs) on the way back, because the inline arm rejects `_runtime`.
- **Inherited values in the properties panel.** The panel resolves workflow → settings today. A
  projection needs the parent's materialized root as a middle layer, so "inherited" shows what
  the child will really get.
- **Run in a projection is a Test run (I4).** It runs the inline workflow on its own,
  materialized exactly as the parent step would launch it (the parent's inherited settings and
  effective vars), and never touches the parent's runs. Test runs go to a separate hidden
  lineage per (parent `workflowKey`, `stepId`), marked `testRunOf`, so they never mix with the
  step's real child history (I5). They are reachable from the inline view's run panel, are
  labelled "Test run", and follow `runs.maxRuns` retention like any lineage. Because the
  definition is materialized from the parent's _current_ state, a Test run of a step deep in the
  tree inherits through every enclosing level. Dry Run previews the same materialization.
- **Undo:** each projection keeps its own stack. The parent receives one step update per
  write-back; consider coalescing them so Back leaves one parent undo entry.
- **Lifecycle:** delete the projection on Back and when the parent view closes. Mark it
  (`projectionOf: { address, stepId }`) so a crash's leftovers are garbage-collected, and so it
  never appears in the dropdown, history search, the trash, or `WorkflowRunSelector`.
- **Parent is a run, not a draft.** A pending inline step is editable under the mutable-head
  policy. Once its child has launched, the definition lives in the child's run file: "Edit"
  becomes "Open run →" instead.
- **Navigation:** a breadcrumb in the header (`Parent › Step 3 › Step 2`) with Back. This
  reverses the Overview's "no navigation stack or breadcrumb" decision, which was about child
  _runs_; this one is about editing.
- **Hosted browser:** gets this for free through `DashboardMessageRouter`, as long as the
  projection is per client address.

### The step editor after this change

- Source: **[File | Inline]**.
  - **File:** path and **Browse…**, plus **Inline a copy** (copies the file's definition into
    an inline one).
  - **Inline, empty:** **New inline workflow** (blank) or **Copy from existing…** (a lineage
    dropdown that copies a workflow in, see above).
  - **Inline, defined:** a summary card (N steps, harness, worktree, `finalStep`) with **Edit
    inline workflow →**, **Extract to file…**, and **Refresh from <source>** when it was copied
    and the source still exists.
- **On Fail** is the only field the step itself keeps.
- **Worktree** moves out of the step editor. It is a root property of the inline definition, so
  it is edited in the projection's workflow properties panel like any workflow's.

The step editor never edits a prompt or script in Workflow mode. That removes the File/Inline +
Prompt/Script double switch, the inline worktree picker, the second scroll region and the
duplicate On Fail from the cluttered editor this plan started from. The trade-off: even a
one-prompt lane now takes one click into the inline view to edit its prompt.

## Other surfaces

- **MCP and CLI:** see [CLI and MCP](#cli-and-mcp).
- **Execution preview / Dry Run (I3).** An inline child previews as one collapsible "Runs inline
  workflow: N steps" entry that expands into its steps, resolved with the inherited settings,
  and expands recursively for nested inline children. A File child stays one "Runs _file_"
  entry, because its content can differ by checkout at run time (`WORKFLOW_STEP_PLAN.md` D4b).
- **Save As / export.** `WorkflowLibraryHandlers` serializes by explicit allowlists, so the
  serializer must recurse into inline definitions or nested fields are silently dropped. Asset
  bundling must scan nested prompts for `@file` references too.
- **Completions.** Inside an inline definition, offer the full workflow keys and local step
  numbers for `$step:`/`sessionId`, instead of today's prompt-or-script keys with no step numbers.
- **Variable substitution.** The inline object stays in `VAR_SUBSTITUTION_EXCLUDED_FIELDS`
  (R10); the child substitutes its own definition. Nesting needs nothing more.
- **Trust.** An inline child resolves trust under the parent file's identity and inherits the
  parent's effective `trustedExternalRoots`; it cannot declare its own (I2).

## CLI and MCP

No new tools, flags or `--json` fields. The changes keep the existing surfaces correct once
`workflow` can hold a whole definition.

### MCP server (`src/mcp-server.ts`)

- **Lane shape stays; lane detection gets stricter.** `append_step` with `worktree: { use }`
  still stores `{ prompt…, worktree: <preset copy> }`, a valid single-step-root inline
  definition, so the tool contract and its description don't change. But the helpers in
  `src/utils/McpWorktreePresetResolver.ts` classify the inline object with `isPromptStep`.
  `agentLaneParts` (`:114`) and `laneOrPromptStep` (`:154`) must instead accept only a
  single-step prompt root whose only workflow-only key is a managed `worktree`. Otherwise an
  inline definition that also declares `vars`, `worktreePresets`, `conditions` or `maxSteps`
  could be misread as a lane, and `edit_step` would rebuild it without those keys. Pin it with a
  test.
- **`edit_step` and multi-step inline steps.** They stay uneditable through MCP, as file
  references are. Update the refusal text (`:2088`), which describes lanes in the old "inline
  prompt step" terms.
- **Step text.** `getWorkflowStepText` (`CtrlYokeTypes.ts:1304`) returns `workflow.prompt` or
  `workflow.script`, so a multi-step inline definition yields `undefined`. It feeds MCP's
  `workflow_status`/`read_output` previews (`stepContentPreview`, `stepOutputContent`,
  `getWorkflowStatusStepText`), the dashboard step row and `getSubWorkflowDisplayName`. Give an
  inline definition a summary text ("Inline workflow · N steps", or the single step's
  prompt/script for a single-step root), in that one shared helper.
- **Boundary validation.** `materializeAppendStep` (`:646`) and `laneEditChange` call
  `inlineRunBoundaryErrors`
  (`PromptFileParser.ts:128`). Replace it with the recursive "validate as a workflow" check (see
  [Validation](#validation)). For a single-step lane the result is the same: `$previous` in its
  only step still addresses nothing.
- **Presets and conditions in a nested orchestrator (I8).** `materializeMcpWorktreePreset` and
  `{ use }` conditions resolve against the attached run's own root, so an inline child that
  declares `worktreePresets`/`conditions` (I2) works with no MCP change: its agent queues lanes
  from its own presets. The parent's catalogs are **not inherited**. A lane's agent therefore
  cannot queue further lanes, which keeps the parent plan's "lane agents implement, they don't
  queue". A copied orchestrator brings its own catalogs, because Copy from existing copies the
  whole definition.
- **`read_output` sibling-lane gap (cleanup 8).** A parallel group member is limited to output
  from before its group's start boundary, but only for the attached run: the guard at `:2441`
  keys `groupBoundary` on `selected === attached`. Through `run: { … }` a member can still read
  the child run of a sibling lane that is running beside it. The comment there ("Parallel
  sub-workflow members do not exist yet; rounds 6–7 must restrict…") is stale; the restriction
  never landed. Fix: when the caller is a group member, `resolveSelectedRun`'s descendant walk
  accepts a descendant only if its top-level ancestor in the attached run was started by a step
  before the boundary, or by the member's own step.
- **`global_status` and descendant reads.** Projection lineages never execute, so they never
  appear. Test-run lineages (I4) do run: `GlobalWorkflowStatusService` should label them as test
  runs of their parent step rather than list them as unrelated workflows. `resolveSelectedRun`'s
  walk follows each run's `parentRun`, which I5 leaves unchanged, so descendant reads need nothing
  else.

### CLI

- **Dry Run (I3).** `CliTerminalFormatter` (`:689-705`) prints an inline child as one "child
  run" line with its worktree. Render the nested preview `ExecutionPreviewService` will produce
  as indented steps, recursively. A file child keeps its one "Runs _file_" line.
- **History and selectors.** `ctrlyoke history` lists every lineage key
  (`HistoryInspectionCommands.ts:2031`). Hide projection lineages, and show child and test-run
  lineages under their parent. `--workflow` goes through `CliRunSelector` →
  `matchWorkflowSelector`, so it gets the name rules from
  [Where children appear](#where-children-appear) with no CLI-specific code.
- **`--var` (I1).** Inline children already receive the parent's effective vars, and
  `warnUnusedCliVariables` (`cli.ts`) walks every object in the parent, inline definitions
  included, and follows file children found at any depth. Nested inline workflows need no change.
  Add a test with a variable referenced only two inline levels down.
- **`run --json`.** `subWorkflowRuns` keeps its shape (direct children, by `stepId` or `pass`).
  With I5, a step's `workflowKey` is the same on every parent run; `runRef` still identifies the
  run. That is a value change, not a shape change, and the field is unreleased.
- **Continue (I7).** `ctrlyoke run --run <child run>` takes the same `parentRun`-keyed rewind as
  the dashboard. Cover it with a CLI test, since that is the path the old rule got wrong.
- **Relative paths inside an inline definition** (file children, `@file` references) resolve
  against the **enclosing file**, at any depth, as an inline prompt's references do today (the
  child's source definition path is the parent's trust identity). The CLI's
  `warnUnusedCliVariables` already passes the root's path down; keep the runtime and the CLI on
  the same base.

## Related cleanup

Rolled in on 2026-11-29. Each item either touches code this plan rewrites anyway or gets
simpler because of it.

1. **Extract sub-workflow execution from `WorkflowExecutor`.** About 780 lines of
   `WorkflowExecutor.ts` (7.7k lines) are sub-workflow code: `executeSubWorkflowStep` (`:3436`),
   `runSubWorkflowStep`, `recordSubWorkflowSettlement`, `prepareSubWorkflowLaunch`,
   `parseSubWorkflowChild`, `hasSubWorkflowChildChanged`, `prepareParallelSubWorkflowMember`,
   `takePreparedSubWorkflowMember`, `isSameSubWorkflowFile` and `ancestorPathsForChild`
   (`:4191`). Move them into a `SubWorkflowStepRunner` the executor delegates to, **before**
   the materializer and child-lineage changes, so those land in the small module.
2. **Rename `APPEND_MODES.INLINE`** (`DashboardConstants.ts:3619`). There it means "splice the
   file's steps into this run", which collides with "inline workflow". Rename it to
   `APPEND_MODES.STEPS` (`"steps"`). It is internal (`workflowMutation.ts`,
   `DashboardMessageRouter.ts`, `WorkflowOrchestrator.ts`) and the `appendMode` message field
   is unreleased, so no alias is needed.
3. **Queue entry points accept an existing workflow.** **Queue as Sub-workflow…** (New menu,
   workspace viewer, VS Code command), **Queue Workflow to Run Next…** and **Run Workflow
   Alongside Current Step…** take a file only today. Their picker also lists the project's
   workflows (lineages), and picking one appends an inline step copied from it, as **Copy from
   existing…** does in the editor. This covers "compose three dashboard-built workflows" without
   opening the step editor. The VS Code Explorer command stays file-only, since it starts from a
   file.
4. **Child runs re-run their interrupted step on any continue (I7).** Only a D6 continuation
   re-runs the step a stop interrupted today; continuing the same child from its own row or with
   `ctrlyoke run --run` skips it (the open question at the end of `WORKFLOW_STEP_PLAN.md`'s
   Decisions). With I5, children are reached through the parent, so a direct continue becomes
   common and the mismatch shows. Key the rewind on the run having a `parentRun`, not on who
   calls. Top-level runs keep the released rule, so there is no **Changed** entry.
5. **"Started by" resolves through `parentLineage`.** It is unavailable today when the parent
   lineage is not in `recentWorkflows` (`WORKFLOW_STEP_PLAN.md` round-5 Decision). With I5 the
   child's descriptor names its parent's key, so the link resolves directly and is unavailable
   only when the parent lineage is actually gone (deleted, or an imported bundle).
6. **Validate typed workflow paths in the editor.** Only a picked file goes through the
   backend's resolution check (`NORMALIZE_SUB_WORKFLOW_STEP_FILE`); a typed path is saved
   unchecked and fails at launch. Run the same check on a debounce/blur and show the error under
   the field, as the prompt editor's file-reference badge does.
7. **Pass `delegationChain` to a child once.** It reaches a child through both the factory's
   `executionOptions` and the `loadPromptFile`/`loadFromMemoryOrThrow` options (recorded debt in
   `WORKFLOW_STEP_PLAN.md`'s Decisions). Fold it into the launch request while that path is being
   reworked.
8. **Confine a parallel member's `read_output { run }` to its own side of the group.** See
   [MCP server](#mcp-server-srcmcp-serverts). This was a missed step of the parent plan's rounds
   6–7, found during this review.

Left out as separate changes: a catalog editor for `conditions`/`worktreePresets`, a
template-variable allow-empty flag, `ranWith` in `run --json`/MCP, a qualified CLI progress
prefix for same-named siblings, and
[`steps-panel-rerenders-on-every-output-entry`](../bugs/backlog/steps-panel-rerenders-on-every-output-entry.md),
which predates sub-workflows.

## What changes or breaks

Nothing user-facing has shipped, so everything below is internal rework plus `[Unreleased]`
CHANGELOG rewrites.

- **D13 code.** About 149 references across 32 files, including
  `InlineSubWorkflowDefinition`/`isInlineSubWorkflowDefinition` (`CtrlYokeTypes.ts`),
  `materializeInlineSubWorkflow`, `WorkflowStepSanitizer`, `PromptFileParser`'s inline arm and
  boundary checks, `ExecutionPreviewService`'s inline branch, `RunContinuationService`,
  parallel-group preflight for inline members, and the editor (`editorStore.subWorkflowInline`,
  `SubWorkflowStepFields.tsx`, `utils/subWorkflowStepProperties.ts`, `useRunDispatchTargets`,
  `DryRunModal`).
- **Tests:** `InlineSubWorkflowMaterializer.test.ts`, `ExecutionPreviewService.test.ts`,
  `WorkflowStepSanitizer.test.ts`, `subWorkflowStepProperties.test.ts`, `editorStore.test.ts`,
  `SubWorkflowStepFields.test.tsx`, and the inline surfaces in
  `schemaUiPropertyRoundTrip.integration.test.ts`.
- **Docs:** `docs/workflows/sub-workflow-steps.md`, `docs/workflows/yaml-format.md`, generated
  `docs/reference/workflow-schema.md` (via `npm run schema:update`), and possibly
  `docs/reference/mcp-tools.md`. Templates that describe lanes
  (`agents/workflow-orchestrator.agent.md`, `skills/ctrlyoke-syntax/SKILL.md`,
  `agents/ctrlyoke-tech-support.agent.md`) need a wording check.
- **CHANGELOG `[Unreleased]`:** the entries for Workflow mode in the step editor, single prompt
  or script inline, inline completions, and inline Dry Run.
- **Child lineage identity.** Every child launch currently creates a new lineage; I5 changes
  that for file children too, so child run history and `parentRun` links take a new shape.
- **Reversed plan decisions:** D13 "single step only"; Not In Scope "multi-step inline
  definitions" and "parent output inside an inline child" (now I9); the Overview's "no
  breadcrumb".

**Release timing.** Because a single-step root is a subset of a full definition, widening
inline later would be **additive at the schema level**. The step editor's UI is not a compat
contract either. So the schema half does not have to land before the next release. Two things
do need settling first. Inline accepting `vars`/`maxSteps`/`worktreePresets`/`conditions` is a
loosening, which is additive later. I5's child-lineage identity is persisted state, so shipping
lineage-per-launch first would leave released users with scattered child histories that the
new scheme cannot fold together.

## Suggested phasing

0. **Prep cleanup.** Extract `SubWorkflowStepRunner` (cleanup 1), rename `APPEND_MODES.INLINE`
   (2), pass `delegationChain` once (7). Behaviour-neutral, so the existing tests pin them. The
   `read_output` sibling-lane fix (8) is independent and can land here too.
1. **Schema and runtime.** `workflowDefinition` recursion, materializer overlay, recursive
   validation, generators. YAML authoring of nested inline workflows works end to end.
   `$parent:` references and `priorContext: { parent }` (I9) land here as well, since without
   them a multi-step inline workflow can't use its parent's output.
2. **Child lineage per parent step.** `parentLineage`, dropdown nesting/hiding, selector name
   rules, "Started by" through `parentLineage` (5), the child continue rule (4, I7).
3. **Dashboard editing.** The Source switch, the summary card, projection lineages with
   write-back and breadcrumb, nesting, Test run, nested Dry Run, typed-path validation (6).
4. **Copy from existing.** The lineage dropdown, Inline a copy, Extract to file, Refresh from
   source, and the queue entry points' existing-workflow picker (3).

## Decisions

Settled with Nathan on 2026-11-29. They are numbered I1–I9 so they don't collide with
`WORKFLOW_STEP_PLAN.md`'s D1–D14, which this plan also cites.

| #   | Question                                                                | Decision                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Does a host `--var` beat an inline definition's own `vars` default?     | **Yes.** Host overrides beat every authored default at every depth, as for file children. Inline `vars` only override the parent's authored defaults.                                                                                                                                                                                                                                   |
| I2  | Which workflow-only keys may an inline definition declare?              | **`worktreePresets` and `conditions`: yes. `trustedExternalRoots`: no**, always the parent's effective set; trust stays a property of the approved file.                                                                                                                                                                                                                                |
| I3  | Dry Run of an inline child?                                             | **One collapsible entry that expands recursively.** File children stay a single "Runs _file_" entry.                                                                                                                                                                                                                                                                                    |
| I4  | What does Run do while editing an inline workflow?                      | **Test run**: the inline workflow alone, materialized as the parent would launch it, in a hidden per-step test lineage. Never touches the parent's runs.                                                                                                                                                                                                                                |
| I5  | Child lineage identity?                                                 | **One lineage per parent step** (parent `workflowKey` + `stepId`/`finalStep`), reused across parent runs, for File and Inline children alike.                                                                                                                                                                                                                                           |
| I6  | Link to an existing workflow by key?                                    | **Rejected**: keys are personal state and break in CI and on other machines; Extract to file covers reuse. **Copy from existing** ships, with **Refresh from source**.                                                                                                                                                                                                                  |
| I7  | Does continuing a stopped child directly re-run its interrupted step?   | **Yes, for any run with a `parentRun`**, whoever continues it, matching D6. Top-level runs keep the released rule. Answers `WORKFLOW_STEP_PLAN.md`'s last open question.                                                                                                                                                                                                                |
| I8  | Do inline children inherit the parent's `worktreePresets`/`conditions`? | **No.** An inline child has catalogs only if it declares them (Copy from existing brings a source's own). Lane agents therefore can't queue further lanes.                                                                                                                                                                                                                              |
| I9  | How does a child read its parent's output?                              | **Explicit `$parent:` references** (`$parent:previous`, `:step:N`, `:all`, `:finalStep`, with `:summary`) and `priorContext: { parent }`, resolved lazily through `parentRun`. Allowed in file children too; a parentless run fails the step. Rejected: implicit fall-through (ambiguous; Extract to file would change its meaning) and baking output in at launch (stale and bloated). |
