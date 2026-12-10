# Inline Workflow Definitions Plan

**Status:** Proposed follow-up to `WORKFLOW_STEP_PLAN.md`; reviewed against the implementation
on 2026-11-29. Implementation is complete (2026-12-01); see [Progress](#progress). See [Decisions](#decisions) and
[Review 3](#review-3-2026-11-29) and [Review 4](#review-4-2026-11-29) for the amendments to the
original design. Review 4 settles every point Review 3 left open, for a single all-at-once
implementation.

Last reviewed against code: 2026-11-29. This revisits the sub-workflow step from
[`WORKFLOW_STEP_PLAN.md`](../implemented/WORKFLOW_STEP_PLAN.md), mainly D13 (inline
single-step definitions), the D14 lane storage shape, and the Dashboard → Editor section.
Sub-workflow steps are **not in a release yet**: `v0.10.0` (the latest tag) has no
`subWorkflowStep` in `schemas/workflow-schema.json`, and the sub-workflow CHANGELOG entries are
under `## [Unreleased]`. This frees the unreleased contracts, not the existing workflow,
descriptor, or history contracts used by earlier releases.

## Goal

A sub-workflow step picks its workflow in one of two ways:

1. **File**: a workflow file path. Unchanged.
2. **Inline**: a **full workflow definition** inside the parent: several steps, a `finalStep`,
   `parallel` groups, and every workflow-level property. It can contain its own sub-workflow
   steps, inline ones included, nested to any depth. An inline workflow starts blank or as a
   **copy of an existing workflow** in the project.

In the dashboard, an inline step has an **Edit inline workflow** button instead of an embedded
prompt or script editor. It switches the dashboard to the inline workflow, with a way back
to the parent, and the same editing works at further levels. The step editor never edits a prompt or script directly in
Workflow mode, which removes the clutter of the current editor (see
[The step editor after this change](#the-step-editor-after-this-change)).

## Is it possible?

Yes. The runtime is mostly ready; the dashboard's editing model is the real work.

- **Runtime.** Reuse the standalone child-run path, not the existing single-step
  materializer unchanged. Normalize the authored object before applying inheritance and
  entering `loadFromMemoryOrThrow`, which expects flat `PromptFile.steps`. `SubWorkflowLauncher`
  currently checks `steps.length` after the inline load; require a successful load and use
  `hasExecutableSteps` so `steps: []` with a `finalStep` actually runs. A blank editor
  projection is a staging state, not an executable definition.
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

Factor shared, **open** definitions for the four authored arms (multi-step, single-step
prompt, script and workflow). Compose and close them separately at the outermost file and
inline use sites with `unevaluatedProperties: false`. Merely adding wrapper properties next
to a `$ref` to today's closed root arms will still reject those properties inside the
referenced arms. The file wrapper retains the existing template harness exception (R8),
file metadata and working-file arm; the inline wrapper applies concrete harness rules.
An outer template can defer an inline harness placeholder: the inline schema admits the
pattern, the parser rejects it unless the outermost file has `_templateMeta`, and the
instantiated file is verified with the concrete rules. Then:

- **Today's inline shape stays valid.** `{ prompt, harness, worktree }` is a single-step prompt
  root. Normalize shorthand through the file parser's single-step rules, but do not move
  inherited execution properties onto that step. Lanes queued by MCP `append_step` (D14)
  and authored single-step lanes keep their shape. The current inline script arm uses
  `scriptStep`, while `rootScriptStep` is a separate allowlist; pin legacy script options
  (including `ignoreCase` and `errorBehavior`) in schema **and** load/save fixtures,
  not just an example with `script`.
- **Recursion.** Reuse the inline schema through `subWorkflowStep.workflow` in the
  shorthand workflow arm, queue (including parallel members) and `finalStep`. The inline
  definition itself may also be that shorthand (`workflow: { type: workflow, workflow: … }`);
  the parser and normalizer must accept it as the schema does (`describeInvalidInlineSubWorkflowDefinition`
  still rejects it after round 2).
- **Excluded inline:** `$schema`, `schemaVersion` and `_templateMeta`. `schemaVersion` belongs
  to the file, so an inline definition always has the enclosing file's version. Also excluded:
  the working-file-only keys the "Multiple Steps (or Working File)" arm admits (root `_runtime`,
  `parallelGroups`, `definitionRevision`, `startedAt` and the other run-file bookkeeping).
- **Reject forbidden fields explicitly.** Unknown-key closure failures are warnings in
  normal loads (`PromptFileParser`'s relaxed schema). Do not rely on closure to reject
  inline trust or working-file keys: hard-reject them and reject `_runtime` at every
  definition/step boundary, including `finalStep` and parallel members. Authored input is
  rejected; converting a trusted working file to authored content strips runtime instead.
  Traverse workflow structure, not arbitrary objects such as `vars` or `env`.
- **One stored form: authored.** An inline definition is authored content, so the parent's
  draft and run files hold it in the authored shape: `parallel:` groups nested in `steps`, not
  the working file's flat `steps` + `parallelGroups` index ranges. Only the boundaries convert
  it. The projection (see [Editing](#editing-an-inline-workflow-in-the-dashboard)) converts on
  open with the parser's normalization, as a file load does, and on write-back with
  `buildAuthoredWorkflow` (`WorkflowStepSanitizer.ts:200`). Materialization converts it once,
  for the child's run file. The YAML, the run file and MCP therefore always show the same
  nested shape.
- **Names.** The wrapper's dispatch-resolved `name` names the child, then the inline workflow
  name, then the existing parent/position label (including a final-step pass). A shorthand
  root `name` still labels its single step during normalization; if used as the lineage-name
  fallback, don't remove it from the step. The parent step editor changes only the wrapper's
  name, colour and enabled state (round 15).

- **Workflow-only keys:** inline accepts `worktreePresets` and `conditions` (I2), so a nested
  orchestrator works like a top-level one: its own MCP agents queue lanes from its own presets.
  Support these on the multi-step form; don't accidentally widen the released file-root arms
  that disallow them. A shorthand that needs catalogs can be expanded to `steps: [...]`.
  Inline **rejects** `trustedExternalRoots` and always inherits the parent's effective set.
  Approval is keyed to the authored file's identity, and trust should stay a property of the file
  the user approved, not of a subtree inside it.

`workflow` stays a `oneOf` of a string (a file path) and the authored inline object.
Copying an existing workflow produces an ordinary inline definition, so it needs no schema form.

### Generated-artifact risk

`scripts/generate-schema-docs.mjs` inlines every `$ref` that does not point at a documented
section (`:526`). A self-referencing `workflowDefinition` would inline forever unless it is
made a documented section. Check the same thing in `WorkflowSchemaOutline.ts` generation,
`SchemaDescriptions.ts`, completions (`getValidKeysAtPointer`, R15's per-type arm lookup), and
`VarSubstitutionPolicy.test.ts`, which walks schema locations. Guard cycles on the active
schema traversal path, not with a global visited set that drops valid sibling branches.
Use the real instance pointer to traverse a finite authored definition. Audit template
instantiation and bundle export/import version gates as well as schema generation.

## Inheritance (replaces D11/D13 for inline)

Keep D13's "inline behaves like part of the parent" rule and extend it to a whole definition.
The effective layers for an inline child's step, highest first:

1. the inline step's own keys;
2. the inline definition's root keys;
3. the parent's materialized root (`INLINE_INHERITED_EXECUTION_KEYS`);
4. settings defaults.

- **Variables (I1):** the parent's vars, overlaid by the inline `vars`, then the host overrides
  on top. A host override beats every authored default at every depth, exactly as for file
  children (D11). An inline `vars` entry only overrides the parent's authored default. The only
  host override today is CLI `--var`. VS Code has no host-level vars (round-17 Decision).
  - **Materialization has to change to get this order.** Today the materializer copies the
    parent's _effective_ vars (`getRunStartView(context).vars`, `WorkflowExecutor.ts:3885`), and
    the CLI has already merged `--var` into the parent's working file (`cli.ts:1430`). Overlaying
    the inline `vars` on that would let an inline default beat `--var`. So the child host must
    re-apply its overrides after materialization, as it already does for file children.
    `CliWorkflowInstanceFactory`'s `prepareParsedWorkflow` hook runs `mergeCliVarsIntoWorkflow`,
    but only in `loadPromptFile` (`WorkflowInstance.ts:1948`). Run the same hook in
    `loadFromMemoryOrThrow` too. Then every level computes `parent ⊕ inline ⊕ --var`, and a
    grandchild gets the right answer from its child's root, which already holds `--var`.
- **`maxSteps`:** the inline definition's own value, else the parent's (as today).
  Preserve authored inherited placeholders and use the same normalized materializer in
  execution and preview. Apply CLI overrides before computing any run-start values for
  either path, not only after preflight has classified a worktree.
- **Run-scoped keys** (`sessionId`, `resumeSession`, relative `priorContext`, and
  `priorContext: { parent }`, I9) are still never inherited from the parent root, as the
  materializer does today for the existing run-scoped keys. Preserve the existing exception
  for `priorContext: { workflow, run }`, which addresses the same run in either definition.
  On the parent's root, `{ parent }` means the parent's own parent, so
  inheriting it would point the child two levels up. Inside the inline definition these keys are
  now legitimate: step 3 may resume step 2's session or read `$previous`.
- **Worktree placement is separate from execution-property inheritance.** Omission means
  inherit the parent's execution checkout (D4a), not `defaults.worktree`. Preserve an
  explicit `false` or other valid worktree form and use the same materialized,
  run-start-resolved value for preflight, preview and launch. Preserve the existing
  omission through `PromptFileLoader` so `WorkflowInstance.inheritParentExecutionRoot`
  and startup can distinguish it from an explicit placement.
- File children keep D11: nothing is inherited except the execution root and `--var`.

## Validation

D13's boundary validation rejects `$previous`, `$step:`, numeric `sessionId` and relative
`priorContext` anywhere in an inline step. With a multi-step definition, replace it with
**validate the inline definition as a workflow in its own right**: step numbers are local to
it, counted in normalized queue order (parallel members occupy individual positions).
Reuse the existing topology and reference rules, but do not assume `validateWorkflowSteps`
alone checks ordinary sequential reference bounds; it concentrates on emptiness, step
content and parallel validation. Add the missing inline-boundary checks, including invalid
explicit references in step 1 and valid references to earlier local steps/passes.
Keep the existing behavior for workflow-level defaults on steps with no prior output
rather than rejecting a root default just because it also applies to step 1. Share the recursive
validation across file load, text diagnostics/CLI validate, projection commit, copy and
queue mutations, and child preflight. Report source pointers down through `workflow`,
`parallel` and `finalStep`; do not store the normalized copy back into the parent.
A parent's `$step:N` that names the inline step still means the child's
full output (D12). Full output from a multi-step child can be large, so `:summary` matters
more. Reading the parent's output from inside the child is the explicit `$parent:` form (I9,
below).

**Reference shifts.** `StepReferenceShifts.ts` reports references that a parent edit leaves
pointing somewhere else. With inline definitions it must:

- **leave local references inside an inline definition alone.** An insert into the parent
  never renumbers the child's `$step:2`. Today these references can't exist (D13 rejects them),
  so nothing yet tells the walker to stop at the inline boundary;
- **Warn on `$parent:step:N` and `priorContext: { parent: [...] }` in definitions belonging
  to affected unstarted inline wrappers, including the parent's `finalStep`.** Scan the
  direct child's root, queue, parallel members and final step, then stop at each grandchild
  boundary. Report the changed destinations; never rewrite authored selectors or block
  a topology edit.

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

For example, `$parent:step:summary:1-3` puts `summary` immediately after the kind, just as
`$step:summary:1-3` does. The property form is
`priorContext: { parent: <local selector> }` (e.g. `{ parent: previous }`,
`{ parent: { previous: 2 } }`, `{ parent: [1, 3] }`). It accepts the existing same-run
selectors, not a workflow/run address or another `{ parent }` scope.

**Resolution.** Resolve lazily with `RunOutputResolver`. Add a separate, launch-authorized
parent scope to `createPriorContextResolver`: `AddressedPriorContextResolver` currently
admits only terminal runs and must continue to do so for `{ workflow, run }`. Reuse its
workspace/address checks, not its terminal-only path or a caller-supplied run selector.
`SubWorkflowParentLink` identifies the launcher but does not record what was visible then.
Persist the launch snapshot's queue boundary, timeline cutoff and definition revision (or
equivalent immutable definition reference) **per child run**, in the manifest's
`launchContext` (see [Child-run identity](#child-run-identity-one-child-lineage-per-parent-step)). Use the same values for
preflight, launch and reattachment, rather than recalculating from the current parent file.
Earlier steps can receive follow-up output while a child runs, and a stopped child can be
continued after its parent is rewound. A continuation must not see newly appended output
or later passes; include output reached through earlier workflow steps in that guarantee.
Treat missing/unverifiable scope (including an imported `parentRun` backlink alone) as
unavailable; never fall back to the latest run. Each level reads only its immediate parent.

**Boundaries:**

- "Before this workflow step" is the parent's view at dispatch. For a parallel lane use
  the group's start boundary; for a final-step child use the queue after that pass's queue
  phase, and only final-step passes **before** the launching pass. A queue-launched child
  sees only passes completed before its launch. Handle ad-hoc group promotion using the
  same admission boundary as the runtime.
- An explicit parent step index outside the visible range is an error (including indices
  into the launcher's group). Validate when the parent is known at authoring time (inline),
  and also at dispatch, after substitution and any topology change. Do not silently drop
  the index as `mergePriorContextReferences` currently does for local references.
- **Sessions never cross**: no `sessionId`/`resumeSession` form addresses a parent session.
- A local `$previous` in an inline workflow's first step stays a validation error. Its message
  now suggests `$parent:previous`.

**Scope: inline and file children alike.** Allowing the token in files means
**Extract to file** keeps every `$parent:` reference. (On
its own that doesn't make Extract lossless: a file child inherits nothing (D11). See
[Extract to file](#extract-to-file).) A run with no parent (a file
run on its own) fails a step that uses `$parent:` at dispatch, with "this workflow was not started
by a parent workflow". It does not silently inject nothing. `ctrlyoke validate` warns (not errors)
on `$parent:` in a root file, since the file may only ever be run as a child.

**Test run (I4).** A test run has no `parentRun` of its own. For an inline definition being
edited from an actual immediate parent run, capture a separate reference scope for the exact
parent run and wrapper position, with the same cutoffs. A nested projection is not a run:
never substitute the outer ancestor's timeline for the immediate parent's. If no matching
run/boundary is available (a draft, a nested edit without an executed intermediate run, or
a future pass with no boundary), warn before testing; a step that actually requests parent
output then fails as in a parentless run. Child runs launched by the test run can use the
test run itself as their normal immediate parent.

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
- `read_output` still never walks upward. `$parent:` is an **author-only** capability,
  because MCP append/edit accepts prompt and retry text today. It is enforced at the MCP
  boundary, with no persisted origin marker:
  - `append_step` rejects any unmasked `$parent:` token in agent-supplied `prompt`/retry
    text, and any `{ parent }` `priorContext`.
  - `edit_step` may keep the selectors already in the step's text verbatim, but rejects any
    it adds. Compare the parsed selector multisets before and after the edit.
  - The token is recognized only in a step's own `prompt`/retry text and in a prompt file the
    author named as `prompt: ./file.md`. It is never recognized inside `@file`-attached
    content, so an agent can't smuggle one in through a file it wrote. Pin this with a test.
  - `{{var}}` values are author-defined, so a var that substitutes to a `$parent:` token is
    allowed.
  - An author's workflow-level `priorContext: { parent }` default still applies to an
    agent-queued step.

## Existing workflow: copy into inline

Picking an existing workflow copies its current definition into the step as an inline
definition: the lineage's `latestRunRef` run file, else its draft. One shared
`buildInlineCopy(source, targetBaseDir)` helper turns that into an inline definition. Copy
from existing, Inline a copy, Refresh from source and the queue entry points (cleanup 3) all
use it:

- strip `_runtime` at every depth and the working-file bookkeeping, and convert the result to
  the authored shape (see [Schema](#schema));
- drop the keys inline rejects: `$schema`, `schemaVersion`, `_templateMeta`, and
  `trustedExternalRoots` (I2). Dropping trust roots is reported in the result, because the
  copy's external `@file` references then need the parent's trust;
- **Preserve each reference's actual base.** Extend `rebaseWorkflowStepPaths` and use the
  existing resolvers/formatters. `./` and `../` context references are definition-relative;
  bare and named-root `@`, `#sym` and `#selection` paths are not. Standalone prompt paths
  and file-child paths have their own resolution rules. Walk root defaults, queue,
  `finalStep`, retry prompts and nested inline definitions; stop at file children after
  rebasing their path, not their contents. Preserve the kind, quoting and directory marker.
  A dashboard-only definition has **no** file-relative base. Use a valid workspace/named-root
  spelling when converting into it, or report an unresolvable reference before saving.
  Script commands, hooks and worktree setup are not prompt references; don't rewrite
  arbitrary strings. If copying changes the identity of a path or approval that cannot be
  carried, show it in the confirmation or refuse the conversion where no valid spelling
  exists. Extract uses the same conversion in the other direction.
- **Copy a definition, not an execution environment.** Working files hold two non-authored
  kinds of value: settings defaults that `PromptFileLoader.populateSettingsDefaults` writes
  into every new working file (`PromptFileLoader.ts:270`), and CLI `--var` values merged into
  `vars` (`cli.ts:1430`). The source is chosen so neither leaks:
  1. **The lineage has an `originalFile` that still exists and parses:** copy from that file.
     It is purely authored, and only file-backed lineages can have `--var` values (VS Code
     has no host vars, and the CLI always runs from a file). The confirmation says the file
     was used, so dashboard edits made to that lineage's runs are not included.
  2. **Otherwise** (a dashboard-created lineage): copy the head definition (`latestRunRef`
     run file, else the draft), minus the root keys the loader defaulted. From now on the
     loader records them in the working file's root `_runtime.settingsDefaultedKeys`. For an
     older working file without that record, drop each root key whose value equals the
     current settings default, and list the dropped keys (names only) in the confirmation.

After that it is just an inline workflow:

- it is portable: committed files, CI and other clones all work;
- it needs no new schema form, no key-based cycle detection, and no launch-time resolution;
- the source's runner lock and history are never touched, so "what if the source is running?"
  doesn't arise;
- later edits to the source don't flow in until the user asks.

**Refresh from source (I6).** A copied inline workflow remembers where it came from and offers
**Refresh from <source>**, which replaces the inline definition with the source's current one.
It is an ordinary definition edit, so it is undoable and goes through the normal write path.
The source's key is **not** written into the authored definition. Keep provenance in the parent
lineage's descriptor, keyed by the wrapper's inline path (I10, see
[Step identity across runs](#step-identity-across-runs)). Because top-level `stepId`s carry
into re-runs, the record follows the step across runs of that lineage. Refresh must go through the same revision/mutability
check as any other replacement and confirm replacement of local edits. No action when the
workflow was reopened into a new lineage, the target cannot be verified, or the source no
longer exists.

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
(`PromptFileLoader.ts:241` → `createWorkingFile` → `createLineage`,
`WorkflowLineageRepository.ts:86`). So a parent re-run creates new child lineages, each at run
1, and history ends up spread across many single-run lineages. This applies to both sources.

**Decision (I5):** key the child lineage by **(parent `workflowKey`, durable step key or the
`finalStep` slot)** and reuse it across parent runs, for File and Inline children alike. A
durable step then has one history whatever its source, and the dropdown nesting has one rule. The
same file run from two different parents gets two histories; that is intended, because each
parent's use of it is a separate context. `createLineage` already supports reuse through
`existingWorkflowKey` (used by `CommitMessageGenerator`).

- **Scope: one parent lineage.** Loading a file creates a new parent lineage each time
  (`createWorkingFile`, `WorkingFileManager.ts:846`), so `ctrlyoke run release.yaml` in CI, or
  re-opening the file, starts new child lineages too. "One history" means across the runs of
  one parent lineage (Run, Re-run, Continue in the dashboard).
- **The key needs a step identity that survives a re-run, and `stepId` doesn't today.** See
  [Step identity across runs](#step-identity-across-runs); it is a prerequisite of this
  section.
- **Lookup.** The parent descriptor holds the index, `childLineages: { [stepKey]: workflowKey }`.
  The child descriptor holds the back-link, `parentLineage: { workflowKey, stepKey }`.
  Scanning every descriptor at each launch (`listLineageKeys` + reads) would cost
  O(lineages). Serialize lookup/create/publish under the parent descriptor lock and recover
  an incomplete allocation rather than creating duplicate lineages on a revision retry.
  A missing directory or mismatched back-link is not authority to adopt another lineage.
  The per-run `parentRun` (D7) remains the exact run link; do not infer a launch or permit
  continuation from the descriptor index.
- **Mixed-host compatibility: no descriptor format bump.** Every new descriptor field
  (`childLineages`, `parentLineage`, `testRunOf`, `testRunLineages`, Refresh records) and the
  manifest's `launchContext` is optional. Descriptor writers spread `...current`, so an older
  writer keeps the fields. The accepted cost of mixing versions: an older ctrlyoke (`v0.10.0`)
  shows hidden lineages at the top level, doesn't cascade trash to them, and lists test lineages like any workflow. None of that corrupts history. Pin it with a test:
  an older-shaped descriptor write (spread of an unknown-field descriptor) keeps every new
  field. Lineages with none of the new fields read as ordinary top-level lineages.
- Child run numbers are the child lineage's own. Label them by parent run ("from run 7 of
  <parent>"); don't force the numbers to match, since a parent run that never reaches the step
  would put them out of step.
- **Start reservation.** Acquire/coordinate the lineage reservation before touching a
  shared draft, promoting a run or changing `latestRunRef`. Current startup can promote
  before taking the runner lock and `existingWorkflowKey` reuses a draft path; just passing
  that option is not a safe launch protocol. Cover an older child being continued while a
  newer parent reaches the same step, including retained terminals and paused owners.
  The conflicting launch must fail via `onFail` without changing the existing run or head.
- Parallel lanes and agent-appended lanes each have their own `stepId`, so each gets its own
  lineage, same as now.
- The child descriptor's name follows the latest definition (the naming rule under
  [Schema](#schema)).
- **Launch context is per run: `launchContext` on the child's manifest.** Don't use the
  descriptor's latest `originalFile`, because one slot can switch from file A to file B or to
  inline between runs. D6's in-memory `SubWorkflowLoadOptions` don't exist after a reload or
  when the CLI addresses a child directly. The launcher therefore writes a new optional
  manifest field in the child's first manifest write, beside `parentRun` (no bump, as for
  `parentRun`):
  - `sourceDefinitionPath`, the base for `./`/`../` references, separate from Save's
    destination;
  - `trustIdentityPath`;
  - `sourceCheckoutRoot` and the inherited execution root (D4a/D4b);
  - `ancestorPaths` (D10);
  - the I9 parent scope: `queueBoundary`, `timelineCutoff` and the parent's
    `definitionRevision` at launch.

  Replay, preview, D6 reattach and direct continue of run A read A's `launchContext`, never
  run B's source or trust. A run from an imported bundle uses it for display only.

- **Lifecycle follows the parent.** Hidden child and test-run history would be orphaned
  when the parent goes away. Trashing or
  deleting a parent lineage takes its hidden lineages with it, and restoring it from the trash
  brings them back. Use one reversible trash action, protect active/paused descendants
  and coordinate deletion with new child launches. Don't cascade removal of a single parent
  run to a child **lineage** that also serves other parent runs. Each child lineage applies
  `runs.maxRuns`; protect exact child runs still needed for a resumable D6 attachment.
  For historical pruned child runs, keep the existing unavailable state (D12a).

### Step identity across runs

I5, Test-run lineages (I4) and the Refresh records (I6) are all keyed by "this step of this
parent". Nothing persistent has that identity today:

- **`stepId` is run-local.** Seeding a new run strips every step's `_runtime` and mints fresh
  UUIDs (`WorkingFileManager.ts:1121`: `ensureStepIds(stripStepRuntime(…))`;
  `StepIdentity.ts`: "Generate a run-local step identity"). A key of (parent `workflowKey`,
  `stepId`) would therefore change on every re-run, and I5 would create a new child lineage per
  parent run, which is exactly today's behaviour.
- **A child run's steps are seeded from a fresh materialization (or file parse) at each
  launch**, so even a carried ID would not reach a grandchild's key.
- **Steps inside an inline definition have no `_runtime`** in the parent at all.

**Decision (I10).** The **step key** is:

1. **Top-level queue steps of a lineage: a `stepId` that is carried into new runs.** Seeding a
   run from a draft or an earlier run of the same lineage keeps each step's `_runtime.stepId`
   and strips the rest of `_runtime`. A run-start `_runtime` that holds only `stepId` already
   counts as not started (`WorkingFileManager.ts:2252`). IDs are minted only for steps that have
   none: new steps, appended steps, and a definition re-read from a file. D6 is unaffected,
   because `childRunRef` is still stripped, so a re-run still launches fresh child runs (into
   the reused lineage).
2. **Steps of a child run: positional IDs assigned at launch.** A fresh launch seeds the
   child's run from a new materialization or file parse, so nothing can be carried. The
   child's load path (`withPositionalStepIds`) assigns deterministic IDs from each step's position in the child definition
   (`p1`, `p2`, a group member `p3.2`), so the same definition gives the same IDs on every
   launch. A re-run of the child's own lineage (not a launch by the parent) carries IDs as
   in (1). Steps appended to a running child later get random IDs, as now.
3. **`finalStep`: the constant `finalStep`.** Passes are told apart by `parentRun.loopIndex`,
   as today.
4. **Inside an inline definition (projection, Test run, Refresh records): the inline path.**
   This is the enclosing top-level wrapper's carried `stepId` (or `finalStep`), followed by
   positions, e.g. `[<stepId>, "p2", "p1"]`. The projection writes back without IDs, so the
   path is the only identity that survives a reopen. The record holding a path also holds the
   exact parent lineage key, so a path never crosses lineages.

**Accepted trade-off (I10).** Positional identity remaps history when an author inserts,
removes or reorders steps inside a child definition. The lineage name follows the latest
definition, so the remap is visible. Do not add fingerprints or generation tracking to
prevent it.

Rules that apply at every level:

- Never reuse an ID when a step is duplicated or copied into another step. A genuine undo
  restores the original ID.
- History lookups and live UI keys that outlive a view include the exact run address, so a
  carried `stepId` is never mistaken for a run identity.
- Before landing, check that nothing assumes a `stepId` is a UUID, or that two runs of one
  lineage never share one (`RunSummaryCache`, timeline lookups, output-history keys).
- Tests: insertion, reorder, same-position replacement, and switching to an older run.

## Where children appear

Two different surfaces are involved:

- **The workflow dropdown** (`WorkflowSwitcher`, fed by `RecentWorkflowCatalog` /
  `WorkspaceSessionManager`). **Decision (I13): hide child lineages from the top level** and
  reaching them through the parent: the step row's existing "Open run →", plus a nested
  disclosure under the parent's row in the dropdown that lists its child lineages, live ones
  first. A running child's state (running, paused, failed, waiting on an interactive
  terminal) bubbles up as a badge on the parent's row, so a child that needs attention is never
  only findable by opening its parent. `isSystemGenerated` is close to this but means something
  else (internal lineages such as commit-message runs), so use the new `parentLineage` field to
  filter instead. This reverses the Overview's "the child … appears in `WorkflowSwitcher.tsx`'s
  dropdown like any other running workflow" (see
  [What changes or breaks](#what-changes-or-breaks)).
- **`WorkflowRunSelector.ts`** is the typed-text selector behind CLI `history --workflow` and
  `priorContext: { workflow, run }`, not the dropdown. Keep exact **keys** working for child
  lineages, so `priorContext` and `ctrlyoke history` can still address a child run. Exclude
  new child lineages from bare **name/slug** matching (`selectorNamesLineage`). Otherwise
  every common step name ("Build", "Tests") turns ordinary lookups into `AMBIGUOUS`.
  Test-run lineages are not prior-context sources via the generic selector;
  test history is reachable through the inline view. Don't retroactively change name
  lookups for older lineages unless there is a migration.

## Editing an inline workflow in the dashboard

Every definition mutation assumes "the definition is a whole working file": `PromptQueue`
(top-level steps only), `WorkingFileManager` `*AtRun`, revision checks, undo/redo, property
sync (`DashboardSettingsSync`), execution preview, completions and step numbering, and the
Run/Re-run header. Three ways to address a subtree:

| Option                      | Idea                                                                                                                                                                            | Verdict                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A. Path-addressed mutations | Add `inlinePath: StepId[]` to the address; every handler applies its edit at that path inside the parent's working file.                                                        | Most direct, but touches every mutation handler, `PromptQueue`, the revision model and undo. Very large.                  |
| B. Client-only projection   | The webview edits the inline definition in a local store and writes the whole object back as one step update.                                                                   | Most dashboard features are backend-driven (queue, step IDs, preview, completions, properties), so this forks the editor. |
| **C. Backend projection**   | Opening an inline step projects its authored definition as an addressed working draft, without making it an independent workflow. Existing editor controls edit the projection. | **Recommended.** Reuse the editor UI and normalization, with a dedicated commit and a restricted action set.              |

Option C details and risks:

- **Open** from the exact parent draft/run address and wrapper ID (or `finalStep`), not
  the current workflow instance. Normalize to flat steps + `parallelGroups` for editing.
  Keep the view and navigation stack per client, with the original definition/trust
  base; neither the projection's temporary path nor a newer run is the base.
- **Creation is lazy, exactly like a new top-level workflow.** Today a new workflow has no
  working file until its first edit (`ensureEphemeralWorkingFile`, `DashboardSettingsSync.ts:676`),
  and a new step joins the queue only on **Add step** / **Queue step** (`StepEditor.tsx:1468-1488`).
  The same rules apply at every level:
  - **Opening writes nothing.** **New inline workflow** (or **Edit inline workflow →** on a
    wrapper that is still a step-editor draft) opens an in-memory projection. It creates no
    working file or wrapper step, and the parent may itself have no
    working file yet.
  - **Untouched means discarded silently.** Back, a breadcrumb jump, switching to another
    workflow, or disconnecting from an untouched projection discards it with no warning,
    as switching away from an untouched new workflow does today. This applies to an
    untouched chain of any depth.
  - **The first edit commits the path from the top down to the edited level, and nothing
    below it.** Edit level _k_ of an uncommitted chain (a step, the name, any property).
    One commit then creates the top-level working file if it has none (the existing
    `ensureEphemeralWorkingFile` path), then the wrapper step at each level from 1 to
    _k − 1_, then applies the edit. Levels below _k_ are not created. A wrapper committed
    this way is added as if **Add step** were pressed, with the step editor's current wrapper
    fields (name, colour, enabled, On Fail), at the position the step editor targets. That
    step-editor draft then becomes the added step. After the first commit every edit commits
    normally, so a committed level never has unsaved state to warn about.
  - **An empty inline workflow is a valid draft.** If the first edit is only a name or a
    property, the wrapper is stored as `workflow: { name: …, steps: [] }`. Drafts and Save
    accept it. The parent's launch preflight rejects it with "Step N's inline workflow has no
    steps", as top-level drafts may have zero steps but can't run.
  - **A step-editor draft keeps today's rule.** Back from an untouched level _k + 1_ returns to
    level _k_ with its step editor exactly as it was: the wrapper for level _k + 1_ is still an
    unsaved step-editor draft (Source: Inline, empty), persisted only in the editor state like
    any draft. Editing level _k_ itself (for example, naming it) commits levels 1 to _k_ and
    leaves that draft alone. Discarding a step-editor draft that the user edited still warns,
    as today.

  Example, three levels, none committed. Naming level 2 creates the top-level draft lineage
  and level 2's wrapper step in level 1. Level 3 is not created: to reach it you would have
  pressed **New inline workflow** in level 2's step editor, and if you went back without
  editing level 3, that projection was discarded and its wrapper is still an unsaved draft in
  level 2's step editor.

- **One authoritative commit.** Stage the projected edit in memory, including nested
  changes; serialize it back to authored form without inherited/default values, and
  commit one wrapper replacement at the outermost addressed parent. Reuse
  `applyRunAddressedMutation`/the matching draft route and the normal run-definition
  anchor, using the parent's expected definition revision (and descriptor revision
  only where the existing draft path requires it). Re-resolve the wrapper and check
  mutability, including `finalStep`, under the existing mutation guard. Only after the
  parent commit succeeds publish the projected change and refresh linked viewers.
  Don't persist a chain of intermediate projection writes or acknowledge a local edit
  before the parent write succeeds. On conflict keep the rejected edit visible or
  recoverable, reload the parent and make the user retry; never silently reapply it.
- **Inherited values in the properties panel.** The panel resolves workflow → settings today. A
  projection needs the parent's materialized root as a middle layer, so "inherited" shows what
  the child will really get. Clear removes the inline override; it does not write an
  inherited value into the definition. Preserve explicit `null` where supported.
- **Run in a projection is a Test run (I4).** It runs the inline workflow on its own,
  using the same inheritance and preparation as a real launch, except for the checkout
  and parent-output policies. Put it in separate test history
  tagged `testRunOf`, keyed by (root parent `workflowKey`, inline path), never a projection key. Don't execute
  a dirty or conflicting projection: test the version the parent actually committed.
  Resolve inherited properties through every enclosing level. Test runs are reachable from
  the inline view's run panel, labeled **Test run**, and follow `runs.maxRuns`.
- **Test checkout (I11).** If the intended child would run in or create a worktree, use
  a fresh managed worktree with `merge: false, keep: true`; never reuse the parent's or
  the child's named worktree. Its `base` and `setup` are decided as follows:
  - The child declares its own managed worktree: use that worktree's resolved `base` and
    `setup`.
  - The child inherits the parent's worktree, and the Test run was opened from a parent run
    whose worktree branch still exists: branch from that branch's tip, with the parent
    worktree's `setup`.
  - Otherwise: branch from the parent's configured `base` (with none, the source
    checkout's `HEAD`, as any managed worktree without `base` does), with the parent
    worktree's `setup`.

  If that base can't be resolved, the Test run refuses with a message naming the missing
  base. It never checkpoints or borrows the parent's live checkout or lease. Require explicit confirmation
  when the intended placement really is the workspace checkout (including `worktree:
false`). An isolated test's descendant launches must not switch back to a real
  checkout, reuse a real named worktree, or merge outside the test tree. This is checkout
  isolation, not a substitute for the existing trust/sandbox controls. The carrier is
  `launchContext.testIsolation` (pass 11), inherited by every descendant launch. A level-1
  Test run opened on a RUN base records the parent it reads `$parent:` output from as
  `launchContext.referenceParent` (never `parentRun`); every other Test run has no parent
  scope.

- **Undo and redo** (amended pass 11). Each projection frame is its own client undo epoch;
  every successful commit is one undo entry in it and one appended entry in each ancestor
  frame's stashed history, so an undo at any level is one wrapper replacement in the parent,
  committed like any edit. A projection reloads after undo/redo instead of maintaining a
  divergent stack. Edits are not coalesced. Undo inside a projection never removes its own
  wrapper: undoing a lazily created level's first edit restores `steps: []` in place, and the
  wrappers are removed by the ancestor's entry.
- **Storage, lifecycle and allowed actions** (amended pass 11, design §1–§4). A projection is
  an in-memory session per client, never a lineage on disk. It has its own view address kind
  (`INLINE`: a DRAFT/RUN base address plus an inline path) and serves the editor surfaces that
  read a definition from disk through a `ViewDefinitionSource` port. It writes nothing but the
  parent; because every edit commits to the parent immediately, a disconnect loses only an
  untouched chain, and a committed chain is rebuilt from base and path (also after a hosted
  reload). No `projectionOf`, no startup sweep, no projection filters. Enforce allowed actions
  host-side with a typed allow-list while a client has frames open: definition edits and
  preview are valid; ordinary Run/Continue, scheduling, history deletion, arbitrary Save/Save
  As and runtime tools must not act on a projection. Test/Extract have dedicated handlers.
  Implementation design: `dev/implemented/INLINE_WORKFLOW_PROJECTION_DESIGN.md`.
- **Parent is a run, not a draft.** A pending inline step is editable under the mutable-head
  policy. Once its child has launched, the definition lives in the child's run file: "Edit"
  becomes "Open run →" instead. If the running parent reaches the step while its projection is
  open, the next write-back fails the started-step check (`assertStepMutable`). Turn the
  projection read-only with a banner and link once an exact child run exists; handle
  failed-before-launch and no-longer-available parents without inventing a link.
- **Navigation:** a breadcrumb in the header (`Parent › Step 3 › Step 2`) with Back. This
  reverses the Overview's "no navigation stack or breadcrumb" decision, which was about child
  _runs_; this one is about editing.
- **Hosted browser:** share addressed routing, but test it independently. The panel and
  multiple tabs can view different depths or the same wrapper; one client's Back or
  disconnect must not close another client's view or publish to the wrong address.

### The step editor after this change

- Source: **[File | Inline]**.
  - **File:** path and **Browse…**, plus **Inline a copy** (copies the file's definition into
    an inline one).
  - **Inline, empty:** **New inline workflow** (blank) or **Copy from existing…** (a lineage
    dropdown that copies a workflow in, see above).
  - **Inline, defined:** a summary card (N steps, harness, worktree, `finalStep`) with **Edit
    inline workflow →**, **Extract to file…**, and **Refresh from <source>** when it was copied
    and the source still exists.
- **On Fail** is the only field the step itself keeps (besides name, colour and enabled).
- **Worktree** moves out of the step editor. It is a root property of the inline definition, so
  it is edited in the projection's workflow properties panel like any workflow's.

The step editor never edits a prompt or script in Workflow mode. That removes the File/Inline +
Prompt/Script double switch, the inline worktree picker, the second scroll region and the
duplicate On Fail from the cluttered editor this plan started from. The trade-off: even a
one-prompt lane now takes one click into the inline view to edit its prompt.

### Extract to file

Extract writes the inline definition to a new workflow file and replaces the step's
`workflow` with its path (paths rebased, see
[Existing workflow](#existing-workflow-copy-into-inline)). The catch is D11. An inline child
inherits the parent's root execution keys and vars, and a file child inherits neither, so an
extracted lane that relied on the parent's `harness`, `model`, `toolPermissions` or a parent var
would run differently. A new trust identity can also **broaden** access if an omitted
`trustedExternalRoots` falls back to broader workspace/user approvals.

**Decision (I12): bake in what it uses.** Extract writes the authored inline definition plus:

- each missing execution key inherited from the parent's authored root (its working root
  minus `_runtime.settingsDefaultedKeys`, as for [Copy](#existing-workflow-copy-into-inline)), including explicit
  null/clears and the addressed `priorContext` exception, plus an inherited `maxSteps`.
  Don't compare against today's settings to decide whether an explicit value matters,
  and don't bake host settings;
- inherited authored `vars` not overridden by the inline root. Don't use
  `warnUnusedCliVariables` to prune them: its string scan is best effort, and external
  prompt files, nested workflows and script `CTRLYOKE_VAR_*` environment reads can use them.

The confirmation lists the added keys (not sensitive values), any unresolved provenance
or checkout difference, and trust changes. Carry an explicit trust restriction (`null`
included) without transferring approvals; if the same scope can't be established, fail
closed rather than silently falling back to broader settings. Recheck secret-grant and
external-root approval under the new file's identity. Host `--var` still reaches the file
child (round 17). Don't claim byte-for-byte equivalence across settings/checkouts.
Write a new file without overwriting an existing one, and revision-check the wrapper
replacement. On conflict keep the parent unchanged and report the created file (or remove
only the still-unchanged file from this operation); undo restores the parent reference,
not an arbitrarily edited file on disk.

## Other surfaces

- **MCP and CLI:** see [CLI and MCP](#cli-and-mcp).
- **Execution preview / Dry Run (I3).** An inline child previews as one collapsible "Runs inline
  workflow: N steps" entry that expands into its steps, resolved with the inherited settings,
  and expands recursively for nested inline children. A File child stays one "Runs _file_"
  entry, because its content can differ by checkout at run time (`WORKFLOW_STEP_PLAN.md` D4b).
- **Save As / export.** `buildAuthoredWorkflow` is shared by Save, template save and run
  bundle export; it currently copies the `workflow` property wholesale. Give it a structural
  authored traversal so nested objects don't bypass sanitization and don't gain root-only
  metadata. Walk nested asset references in `WorkflowBundleAnalyzer` too, using the same
  path semantics as copy/extract. Pin bundle round trips and older importer refusal.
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
- **Step text.** `getWorkflowStepText` returns actual prompt/script text for a shorthand
  inline step. Preserve that contract for content consumers. Add a shared display summary for
  the dashboard row and MCP status/output _previews_ of a full inline definition. Count
  normalized queue members, and distinguish a final-only definition from an empty draft.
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
- **`global_status` and descendant reads.** Projections never execute, so they never
  appear. Test-run lineages (I4) do run: `GlobalWorkflowStatusService` should label them as test
  runs of their parent step rather than list them as unrelated workflows. `resolveSelectedRun`'s
  walk follows each run's `parentRun`, which I5 leaves unchanged, so descendant reads need nothing
  else.

### CLI

- **Dry Run (I3).** `CliTerminalFormatter` (`:689-705`) prints an inline child as one "child
  run" line with its worktree. Render the nested preview `ExecutionPreviewService` will produce
  as indented steps, recursively. A file child keeps its one "Runs _file_" line.
- **History and selectors.** `ctrlyoke history` lists every lineage key
  (`HistoryInspectionCommands.ts:2031`). Keep test lineages out of the default listing and group
  child/test history under its parent. `--workflow` goes through `CliRunSelector` →
  `matchWorkflowSelector`, so it gets the name rules from
  [Where children appear](#where-children-appear) with no CLI-specific code.
- **`--var` (I1).** The child factory's `prepareParsedWorkflow` hook must also run for
  in-memory loads, so `--var` beats an inline `vars` default (see
  [Inheritance](#inheritance-replaces-d11d13-for-inline)). `warnUnusedCliVariables` (`cli.ts`)
  already walks every object in the parent, inline definitions included, and follows file
  children found at any depth. Add tests for a variable referenced only two inline levels down,
  and for `--var x=cli` beating an inline `vars: { x: inline }`.
- **`run --json`.** `subWorkflowRuns` keeps its shape (direct children, by `stepId` or `pass`).
  With I5, a step's `workflowKey` is the same on every parent run; `runRef` still identifies the
  run. That is a value change, not a shape change, and the field is unreleased.
- **Continue (I7).** `ctrlyoke run --run <child run>` takes the same `parentRun`-keyed rewind as
  the dashboard. Cover it with a CLI test, since that is the path the old rule got wrong.
- **Definition-relative paths inside an inline definition** use the enclosing authored
  file at any depth, with the same checkout mapping as today. Workspace-relative and
  named-root references keep their own bases. `InlineParentDefinition` keeps the
  source-definition path distinct from the trust identity; a parent without an authored
  file may have a trust identity but cannot resolve `./`/`../` context references.
  Use the same base in CLI diagnostics, preview and execution.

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
   common and the mismatch shows. A direct continue restores the run's own `launchContext`
   (source base, trust identity, execution root, ancestors), then applies the same
   interrupted-step rewind as D6 in both hosts. It doesn't restore the lease delegation
   chain, because the parent isn't holding its lease for it. The child takes its own lease on
   the recorded execution root, and fails cleanly if another run holds it or the worktree is
   gone. A run imported from a bundle gets none of this, because a parent hint doesn't
   authorize reusing trust, a checkout or delegation. Top-level runs keep the released rule.
5. **"Started by" resolves the exact `parentRun`.** It is unavailable today when the
   parent lineage is not in `recentWorkflows` (`WORKFLOW_STEP_PLAN.md` round-5 Decision).
   Look up the manifest's exact parent `(workflowKey, runRef)` directly; `parentLineage`
   is for grouping, not navigation. A missing/pruned run is unavailable even if its
   lineage still exists. Do not follow the latest run instead.
6. **Validate typed workflow paths in the editor.** Only a picked file goes through the
   backend's resolution check (`NORMALIZE_SUB_WORKFLOW_STEP_FILE`); a typed path is saved
   unchecked and fails at launch. Run the same check on a debounce/blur and show the error under
   the field, as the prompt editor's file-reference badge does.
7. **Pass `delegationChain` to a child once.** It reaches a child through both the factory's
   `executionOptions` and the `loadPromptFile`/`loadFromMemoryOrThrow` options (recorded debt in
   `WORKFLOW_STEP_PLAN.md`'s Decisions). Fold it into the launch request while that path is being
   reworked.
8. **Confine a parallel member's `read_output { run }` to its own side of the group.** See
   [MCP server](#mcp-server-srcmcp-serverts). This is an independent fix to the current
   implementation; don't wait for inline definitions to ship it.

Not part of this plan (each was already out of scope in `WORKFLOW_STEP_PLAN.md`, and nothing
here depends on it): a catalog editor for `conditions`/`worktreePresets`, a
template-variable allow-empty flag, `ranWith` in `run --json`/MCP, a qualified CLI progress
prefix for same-named siblings, and
[`steps-panel-rerenders-on-every-output-entry`](../bugs/backlog/steps-panel-rerenders-on-every-output-entry.md),
which predates sub-workflows.

## What changes or breaks

The sub-workflow contract is unreleased, but existing workflows, run history, locks and
selectors are released. Preserve those contracts and describe the new behavior in the
`[Unreleased]` changelog and public docs.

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
- **Child lineage identity.** I5 changes grouping for new launches of file children too;
  `parentRun` still refers to the exact launching run and step/pass. Keep existing
  attachments, bundle links and CLI output addresses valid.
- **Step identity.** A new run can keep its source's `stepId`s. History/dispatch callers
  must not mistake a carried ID for a run identity (see
  [Step identity across runs](#step-identity-across-runs)).
- **Reversed plan decisions:** D13 "single step only" and "sessions and prior context don't
  cross the boundary" (local references are now legal; parent output comes through I9); Not In
  Scope "multi-step inline definitions", "parent output inside an inline child" (now I9) and
  "expanding child steps inline in the execution preview" (now I3, inline children only); the
  Overview's "no breadcrumb" and "the child appears in the dropdown like any other running
  workflow"; round 7's "a direct continue of a child run uses the top-level continue rule"
  (now I7).

**Release timing.** The whole plan lands before the next release. No release ships the
single-step inline form, lineage-per-launch child history, or a partial subset of this plan.
Every launch after this lands uses I5. Existing child runs from development builds keep their
original addresses and are not migrated.

## Suggested phasing

**Everything in this plan ships, including all eight cleanup items and every acceptance
check.** The phases are a dependency order for the rounds, not a scope cut. A phase is not
done while any of its items is missing, stubbed, or behind a disabled button. Interim guards
(for example, refusing a full-inline edit in the old editor) are allowed only inside a phase,
and the phase that replaces them removes them.

0. **Prep.** Extract `SubWorkflowStepRunner` (1), rename `APPEND_MODES.INLINE` (2), pass
   `delegationChain` once (7), and the MCP sibling-read fix (8). Behaviour-neutral apart from
   (8), so the existing tests pin them.
1. **Schema and runtime.** Shared authored schema and recursion-safe generators,
   normalization and recursive validation, materialization with I1's `--var` order,
   final-only launch (`hasExecutableSteps`), worktree omission vs explicit placement, preview,
   Save/export traversal, shorthand-lane and MCP compatibility. Then I9: grammar, the
   live-parent resolver, `launchContext` parent scope and MCP author-only enforcement.
2. **Child lineage per parent step (I5, I10, I13).** Step identity, `launchContext`,
   `childLineages`/`parentLineage` with the start reservation, cascade trash/restore and
   retention protection, selectors, dropdown nesting with the bubbled-up badge, "Started by"
   through the exact `parentRun` (5), and direct continue (4, I7).
3. **Dashboard editing.** The Source switch, the summary card, projections with one
   authoritative commit, breadcrumb, nesting, hosted routing, the Test run with its isolated
   checkout (I4, I11) and parent scope, nested Dry Run, and typed-path validation (6).
4. **Copy and extraction.** `buildInlineCopy` with path rebasing and source selection, Copy
   from existing, Inline a copy, Extract to file (I12), Refresh from source, and the queue
   entry points' existing-workflow picker (3).

## Acceptance checks

- **Authoring through child launch:** assert that legacy inline prompt/script lanes and
  file/template roots still parse. Execute a nested inline workflow containing a parallel
  group and a final-only child. Round-trip save/export with authored `parallel:` topology;
  assert rejection of forbidden fields (not warnings), including on nested `finalStep`.
  Check null-clears, `--var` at two depths, inherited versus explicit worktree placement,
  and schema documentation/completion generation.
- **Parent scope:** test a valid earlier result, a sibling index, later passes, output
  appended after launch, resume after a rewind, missing or imported parents, valid
  direct-parent output during Test run, and a nested test without an intermediate run.
  Verify author selectors still work when an agent queues a step, but agent-supplied
  selectors can't opt into parent output.
- **Lazy creation:** an untouched three-level chain leaves no working file, wrapper or
  lineage after Back, switch or disconnect. A first edit at level 2 creates exactly levels
  1–2, with level 3's wrapper left as a step-editor draft. A first edit at level 3 creates all
  three levels in one commit, and one undo removes the two wrapper steps (the top-level draft
  stays, as an undone first step leaves a new workflow's draft today). A name-only first edit stores
  `steps: []` and saves; validation then reports the existing "No steps found" message for
  that inline definition, which blocks the launch (an empty inline definition is rejected
  when the file loads, before launch preflight is reached).
- **Editor and conversion:** exercise initial draft, queue and `finalStep` wrappers,
  nested edit/undo, two clients editing one parent, and parent dispatch while open. Read
  the saved parent back, including anchors and revisions. Round-trip copy/extract
  across directories and dashboard-only definitions and verify no host vars or broader
  trust are silently carried. Verify Test run never merges into or borrows a real
  worktree and Dry Run does not create one.
- **History slice:** simultaneous launch and direct continue can't replace a retained
  draft or newer head; moving/replacing a nested step remaps history only within the same
  parent step's child lineage (the accepted positional trade-off in
  [Step identity across runs](#step-identity-across-runs)), never across parent steps or
  lineages, and the lineage name follows the latest definition;
  old child runs retain their own source/parent identity after file/inline switches.
  Cover prune, trash/restore, protected descendants, and mixed-version readers/writers.

## Decisions

Numbered separately from `WORKFLOW_STEP_PLAN.md`'s D1–D14. The table reflects the
amendments in [Review 3](#review-3-2026-11-29) and [Review 4](#review-4-2026-11-29).

| #   | Question                                                                | Decision                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Does a host `--var` beat an inline definition's own `vars` default?     | **Yes.** Host overrides beat every authored default at every depth, as for file children. Inline `vars` only override the parent's authored defaults.                                                                                                                                                   |
| I2  | Which workflow-only keys may an inline definition declare?              | **`worktreePresets` and `conditions`: yes. `trustedExternalRoots`: no**, always the parent's effective set; trust stays a property of the approved file.                                                                                                                                                |
| I3  | Dry Run of an inline child?                                             | **One collapsible entry that expands recursively.** File children stay a single "Runs _file_" entry.                                                                                                                                                                                                    |
| I4  | What does Run do while editing an inline workflow?                      | **Test run** of the committed inline definition with the same inheritance and a separate test history. Checkout and reference-parent rules are explicit; the test does not continue or modify the parent run.                                                                                           |
| I5  | Child lineage identity?                                                 | **One lineage per parent step** (parent `workflowKey` + step key, I10), reused across the runs of one parent lineage, for File and Inline children alike.                                                                                                                                               |
| I6  | Link to an existing workflow by key?                                    | **Rejected**: keys are personal state and break in CI and on other machines; Extract to file covers reuse. **Copy from existing** ships, with **Refresh from source**.                                                                                                                                  |
| I7  | Does continuing a stopped child directly re-run its interrupted step?   | **Yes**, for a child with verifiable persisted launch context, matching D6 regardless of host. Top-level runs keep the released rule; imported parent hints are not authority.                                                                                                                          |
| I8  | Do inline children inherit the parent's `worktreePresets`/`conditions`? | **No.** A multi-step inline child can declare its own catalogs. An MCP-generated lane cannot queue more worktree lanes without a catalog of its own.                                                                                                                                                    |
| I9  | How does a child read its parent's output?                              | **Author-only `$parent:` selectors** and `priorContext: { parent }`, resolved lazily against the authorized immediate parent's launch boundary. Works for file and inline children; a step requesting unavailable parent context fails explicitly.                                                      |
| I10 | What makes "this step of this parent" stable across runs (I5, I4, I6)?  | **Carried and positional step IDs.** A re-run keeps its source's `stepId`s; a child launch gets positional IDs; a step inside an inline definition is addressed by its inline path. Reordering inside a child definition remaps that history, which is accepted (Review 4 restores this over Review 3). |
| I11 | Where does a Test run execute?                                          | **In a fresh, non-merging managed worktree** when the real child would use a worktree; never reuse a real named worktree. Actual workspace-checkout placement requires confirmation.                                                                                                                    |
| I12 | What does Extract to file write?                                        | **The authored definition plus missing authored inherited defaults**, including `maxSteps` and vars, with rebased paths. Preserve or explicitly restrict trust scope; don't transfer approvals or host overrides.                                                                                       |
| I13 | How do child lineages appear in the workflow dropdown?                  | **Hidden from the top level and nested under the parent's row**, live ones first. A child's live state (running, paused, failed, interactive) shows as a badge on the parent's row. Reverses the Overview of `WORKFLOW_STEP_PLAN.md`.                                                                   |

## Review 2 (2026-11-29)

Historical summary; [Review 3](#review-3-2026-11-29) supersedes any conflicting details.

Reviewed against `WORKFLOW_STEP_PLAN.md` (D1–D14, R1–R15, the round decisions) and the code.
The plan's direction holds. Its recommendations are consistent with the parent plan's
reasoning, and every reversal is now listed under
[What changes or breaks](#what-changes-or-breaks). Fixes made in this pass:

- **I5 had no stable key.** `stepId` is minted for each run, so the key changed on every
  re-run. Added [Step identity across runs](#step-identity-across-runs) (I10) and made it the
  first item of phase 2. Test-run and Refresh records now key on the inline path, not an
  ephemeral projection's `stepId`.
- **I1 couldn't be met by the current materializer**, which copies vars with `--var` already
  merged. `prepareParsedWorkflow` now has to run for in-memory loads too.
- **Schema:** `workflowDefinition` carries the root's harness `allOf`; working-file keys are
  excluded; nested `_runtime` is rejected by the parser; inline definitions are stored in the
  authored shape, converted only at the projection and materialization boundaries; the naming
  rule is stated; a fixture test pins today's inline shapes.
- **Copy and Extract rebase relative paths** and drop `trustedExternalRoots` with a notice,
  through one `buildInlineCopy` helper. Extract bakes in what the child inherits (I12).
- **Reference shifts** must leave local inline references alone and shift `$parent:step:N`.
- **Lifecycle:** hidden lineages cascade with their parent's trash, delete and restore, and are
  found through a parent-side `childLineages` index. No descriptor format bump.
- **Projection:** a parent step that starts while its projection is open makes the projection
  read-only. A Test run never runs in the user's checkout when the parent uses a worktree (I11).
- **Dropdown:** nested children with a bubbled-up badge (I13).
- **Corrections:** dropped "dashboard run-time overrides" (VS Code has no host vars), and fixed
  `WorkflowLineageRepository.ts:133` → `:86` and the executor line cited for the materializer
  call. All other cited symbols and line numbers were re-checked and still match.

## Review 3 (2026-11-29)

The full-inline design is worth pursuing. Reuse the authored workflow model and the real
child-run engine; keep copies portable and give the dashboard a projection instead of
adding a second editor. The main changes from the previous review:

- The in-memory loader takes normalized input, and the launcher currently rejects final-only
  children. Recursive schema composition also needs separate file/inline closures and hard
  rejections for fields that change trust or runtime meaning.
- A `parentRun` backlink isn't a read boundary or authorization, and the addressed resolver
  doesn't read live runs. Define both before adding `$parent:` to the grammar.
- Make the addressed parent definition the only durable edit target. Don't give a temporary
  editor draft normal lineage capabilities, and don't allow Test run to land changes in a
  real worktree.
- Copy/extract must preserve reference bases, authored defaults and trust restrictions rather
  than copying a run's effective environment. Reuse existing resolvers.
- (Superseded by Review 4: everything lands together.) Keep lineage reuse out of the inline
  editor's critical path and off the release gate.
  Introduce it only with stable associations, per-run source/trust context and a reservation
  before publication. Keep the existing run addresses.

## Review 4 (2026-11-29)

Reviewed Review 3 for an all-at-once implementation through a Large Spec Loop. Its technical
findings were checked against the code and are kept: the final-only launch check
(`SubWorkflowLauncher.ts:253`), the terminal-only `AddressedPriorContextResolver`,
relaxed-schema warnings instead of rejections, settings backfill in working files
(`populateSettingsDefaults`), open/closed schema composition, the parent launch scope, the
single authoritative projection commit, and the trust and vars rules for Extract.

Changes in this pass:

- **Scope is fixed.** Release timing and phasing no longer make anything optional, separate,
  or "can land later". Every phase item, cleanup item and acceptance check ships.
- **I10 restored as decided.** Review 3's definition-generation fingerprints and its "if this
  mapping is deferred" escape are replaced with Nathan's choice: carried IDs, positional child
  IDs, inline paths, with remapping on reorder accepted.
- **Open points decided:**
  - `launchContext` on the child manifest holds the per-run source base, trust identity,
    checkout, ancestors and I9 parent scope. Direct continue restores it, without the
    delegation chain.
  - No descriptor format bump, with the mixed-version degradation spelled out.
  - Projections are filtered draft lineages owned by one client (superseded pass 11: in-memory
    sessions, see "Storage, lifecycle and allowed actions").
  - Every projection commit is one parent undo entry; edits are not coalesced (undo model
    refined pass 11, see "Undo and redo").
  - The Test run's worktree base and setup rules are fixed.
  - Copy takes its source from `originalFile` when it exists, otherwise from the head minus
    `_runtime.settingsDefaultedKeys`.
  - I9's author-only rule is enforced at the MCP boundary, with no origin marker.

## Progress

Maintained by the orchestrating final step of the implementation workflow; only that step
edits this plan. Each pass reviews the round queued before it, updates this section and queues
the next round.

### Done

- **Round 1 — Phase 0 prep (reviewed pass 2, 2026-11-29; `npm test` green, 8996 + 5069).**
  - Cleanup 1: `SubWorkflowStepRunner` extracted (~7e7ea36e4). `src/core/SubWorkflowStepRunner.ts`
    (~1k lines) takes a narrow `SubWorkflowStepRunnerDependencies`; `WorkflowExecutor.ts` is
    now 6.8k lines. Later sub-workflow line citations in this plan (`WorkflowExecutor.ts:3885`,
    `:4191`) now live in the runner.
  - Cleanup 2: `APPEND_MODES.STEPS` (`"steps"`) and `STEPS_PARALLEL_APPEND_REFUSAL` (~0f1619b16).
  - Cleanup 7: the child's delegation chain arrives only through the load/continuation options
    into `WorkflowInstance.loadedDelegationChain` (~1e1a4e659).
  - Cleanup 8: `resolveSelectedRun` confines a group member to descendants started before its
    group or by its own step, for both `read_output` and `workflow_status` (~d31f7a5ac).
- **Round 2 — Phase 1 schema (reviewed pass 3, 2026-11-29; `npm test` green, 9039 + 5070).**
  - Schema (~f9056063e, required-steps fix in ~b9b1a5380): open `authored*` arms, closed file
    root and `$defs/inlineWorkflowDefinition` (its `not/anyOf` lists the forbidden root keys);
    recursion through queue, parallel members, `finalStep` and the shorthand workflow root.
    Released file roots verified accept/reject-identical against the previous schema with
    Ajv. The docs generator documents the inline definition as its own section; the UI
    descriptions generator guards `$ref`s on the active path.
  - Walkers and completions (~cc543fbfe): `src/utils/WorkflowDefinitionPath.ts` finds the
    enclosing definitions from the instance path; completions use an `inlineWorkflow` outline
    kind; `getValidKeysAtPointer`, `describeWorkflowSchemaValue` and
    `VarSubstitutionPolicy.test.ts` guard cycles on the active path;
    `WorkflowPromptDiagnostics` judges an inline definition as its own run.
  - Type (~b9b1a5380): `AuthoredInlineWorkflowDefinition` =
    `SingleStepInlineDefinition | MultiStepInlineDefinition` with `isSingleStepInlineDefinition`
    / `isMultiStepInlineDefinition`; `InlineSubWorkflowDefinition` survives as an alias.
    Interim guard `assertSupportedInlineWorkflow` (`CtrlYokeTypes.ts`, message
    `MULTI_STEP_INLINE_WORKFLOW_UNSUPPORTED`) is called by the materializer (launch and
    preview) and MCP `edit_step`; the step editor shows multi-step inline as unsupported and
    preserves it. Fixture `src/test/fixtures/prompts/inline-authored.ctrlyoke.json`.
  - Forbidden keys (~9d4cc6695): `src/utils/InlineWorkflowDefinitionWalker.ts` (structure-only
    walk, `stripInlineDefinitionRuntime`); `inlineForbiddenKeyIssues`/`Errors` in
    `PromptFileParser.ts` read the key list from the schema; called from text validation,
    `validateWorkflowSteps` (load + CLI validate) and both MCP lane paths;
    `buildAuthoredWorkflow` strips inline `_runtime`.
  - Review fix: the `launchedChild` test helper in `subWorkflowHost.integration.test.ts`
    matched concurrent lanes by run ref alone and flaked (~eaf297a13).
- **Round 3 — Phase 1 runtime, partly landed (reviewed pass 4, 2026-11-29; `npm test` green, 9059 + 5070).** Two of six
  steps landed; the other four made no changes (see Decisions → "Round 3 stall").
  - Schema follow-ups (~cac48220e): inline `{placeholder}` harness admitted by the schema and
    hard-rejected by `inlineForbiddenKeyIssues` unless the outermost file has `_templateMeta`
    (`outerTemplate` threads through the parser, loader, CLI validate, child preflight and the
    MCP lane paths); `TemplateManager` substitutes nested placeholders. Root arms are now the
    authored arms plus file-only keys, `legacyInlineScript` is gone, and a scratch Ajv battery
    of 55 released roots showed zero accept/reject differences.
  - Save/export, MCP and completions (~0713a3c23): `copyAuthoredInlineDefinition` in
    `WorkflowStepSanitizer.ts` reduces nested definitions through the top-level allow-lists;
    `WorkflowBundleAnalyzer` walks inline prompts at any depth; `inlineLaneParts` in
    `McpWorktreePresetResolver.ts` makes only a single-step prompt root with a managed
    worktree and no `vars`/`maxSteps`/`conditions`/`worktreePresets` a lane
    (`MCP_EDIT_STEP_LANE_GUIDANCE`); `getWorkflowStepDisplayText` in
    `src/utils/InlineWorkflowSummary.ts` summarizes a multi-step definition for rows and MCP;
    `StepReferenceShifts` documents and tests the inline boundary; completions offer local step
    numbers inside an inline queue (counted from the authored `steps`, parallel members
    individually).

- **Round 4 — Phase 1 runtime (reviewed pass 5, 2026-11-29; `npm test` green, 9109 + 5070).**
  Steps 1–3 landed in full; steps 4 and 5 committed partial subsets (both Codex
  `gpt-6.1-terra`, both reported the remainder honestly).
  - Normalization (~390b4c77a): `normalizeInlineWorkflowDefinition` in
    `src/core/InlineWorkflowNormalizer.ts`, built on helpers extracted from the parser into
    `src/core/WorkflowRootNormalization.ts`; the shorthand `type: workflow` inline root is
    accepted and typed (`WorkflowStepInlineDefinition`).
  - Validation (~994938017): `inlineWorkflowIssues`/`inlineWorkflowErrors` in
    `PromptFileParser.ts` replace `inlineRunBoundaryErrors`; local reference bounds live in
    `src/core/InlineWorkflowReferenceBounds.ts`; recursive with deep pointers through queue,
    parallel members, `finalStep` and the shorthand root; forbidden-key findings folded in.
    Called from text validation, `validateWorkflowSteps` and the MCP lane paths.
  - Materializer (~af79ac00b): `materializeInlineSubWorkflow` builds the full child from the
    normalized definition with the inheritance layers, run-scoped key exclusion, `maxSteps`
    fallback, parent `trustedExternalRoots`, own catalogs; `loadFromMemoryOrThrow` runs
    `prepareParsedWorkflow`, with CLI tests for `--var` beating inline `vars` at depth 1 and 2
    and for `warnUnusedCliVariables` two inline levels down.
  - Launch, partial (~575cb9c94): interim guard and `MULTI_STEP_INLINE_WORKFLOW_UNSUPPORTED`
    removed; `SubWorkflowLauncher` uses `hasExecutableSteps`, so final-only children run
    (integration test); `VarSubstitutor` run-start view no longer manufactures an undefined
    `worktree` key; runner preflight classifies the run-start-resolved worktree.
  - Display text, partial (~7028bfa57): `RunOutputResolver` and CLI history use
    `getWorkflowStepDisplayText`.
- **Round 5 — Phase 1 runtime, Dry Run, `$parent:` grammar (reviewed pass 6, 2026-11-29;
  `npm test` green, 9169 + 5074).** All four steps landed.
  - Launch (~de38677b3): D4a single-sourced as `inheritsParentExecutionRoot`
    (`WorktreeResolution.ts`), used by startup, `inheritParentExecutionRoot` and the resume
    path (which used to fall back to `defaults.worktree`; unit-tested only, no
    pause/restart integration test). `classifyInlineChildWorktree` is the one placement
    classifier for preflight and preview. Integration tests: multi-step child with a
    parallel group and final-only grandchild (run file keeps the authored shape), omitted vs
    explicit `worktree: false`, empty definition, ancestor file reference. No single-step
    assumption remained in parallel preflight or `RunContinuationService`.
  - Dry Run backend + CLI (~2d2427d49): `InlineChildPreview` as `subWorkflow.nested`
    (`summary`, `queueStepCount`, `finalStepOnly`, `steps`, `finalStep`, `parallelGroups`,
    `parallelGroupPreflights`); a single-step inline child still previews as the step it
    wraps. Child blockers block the parent step; child diagnostics are re-addressed to the
    parent's `workflow` pointer. `PreviewRedactor` recurses. CLI renders nested steps
    indented; `--json` carries the field.
  - Dry Run dashboard (~f4126ded2): `NestedWorkflowPreview` in `DryRunModal.tsx`, a
    collapsed `<details>` reusing `StepDetail` recursively; export already serialized the
    whole preview; docs in `docs/guide/dry-run.md` and `docs/workflows/sub-workflow-steps.md`.
  - `$parent:` grammar and contracts (~906ffaf36): parsed refs carry `scope`
    (`PRIOR_CONTEXT_SCOPES`, `isLocalPriorContextRef`/`isParentPriorContextRef`) and local
    callers skip parent refs; `ParentPriorContext` + `isParentPriorContext` and schema arm;
    authoring-time bounds for `$parent:step:N`/`{ parent: [N] }` against the launcher's
    position; validate warning `parent-reference-in-root-file`; `PARENT_OUTPUT_UNAVAILABLE_MESSAGE`
    thrown by `CliPromptPreparer` and `AddressedPriorContextResolver`; chips, lint,
    completions and a priorContext dropdown mode; MCP `ParentReferenceGuard`
    (`src/utils/ParentReferenceGuard.ts`, also scans condition `params`);
    `clonePriorContext` keeps `{ parent }` on Save/export.
  - Review fix (pass 6): two stale `CHANGELOG.md` `[Unreleased]` lines (launch "deferred",
    a duplicate Dry Run line) folded into the existing entries.
- **Round 6 — `$parent:` resolution (I9) (reviewed pass 7, 2026-11-30; `npm test` green,
  9193 + 5074).** Steps 1, 2 and 4 landed in full; step 3 landed a subset.
  - `launchContext` (~316954e5e): `ChildRunLaunchContext` (`SubWorkflowTypes.ts`) on the
    child's first manifest write; `computeParentLaunchScope` (`src/core/SubWorkflowLaunchContext.ts`)
    gives `queueBoundary` (group start for a lane, whole queue for a final-step child),
    `finalStepPassesVisible` (`loopIndex` for a final-step child, completed passes for a queue
    child), `timelineCutoff` (parent manifest `nextSequence - 1`) and `definitionRevision`;
    one scope per parallel group (`groupParentScopes`). Continuation passes no context, so the
    recorded one stays. `parentScope` is omitted if the parent manifest can't be read.
  - Resolution (~c559ff51a): `AddressedPriorContextResolver.resolveParent` reads the parent
    only through the running child's own manifest (`parentRun` + `launchContext.parentScope`),
    via a `RunReadCutoff` in `RunOutputResolver` (sequence/revision for the parent, timestamp
    for runs reached through its workflow steps); parentless, unavailable and index-error
    messages in `DashboardConstants.ts`; items tagged `parent="true"`. Integration tests: file
    and inline children, lane boundary + sibling index error, continuation after the parent
    grew, parentless root, unscoped child.
  - Shifts (~b80f4bdc3): `StepReferenceShifts` warns for an inline child's parent-scoped
    selectors when the parent's steps move; validate-warning code in `docs/cli/ctrlyoke.md`.
  - Docs (~8eb4bafeb): "Reading the parent's output" in `docs/workflows/sub-workflow-steps.md`,
    syntax skill rows, `CHANGELOG.md`.
  - Review fix (pass 7, ~396c7f8a6): the `{ parent }` schema description still said "not
    available yet"; regenerated.
  - Deferred to round 7: dashboard prior-context preview and token counts still show
    `PARENT_OUTPUT_PREVIEW_NOTE` even when viewing a child run that has a parent scope; no
    integration test for a parallel group's shared scope, ad-hoc promotion, or a pass-2
    final-step child actually receiving pass 1 (blocked by the bug below).
  - Filed `dev/bugs/backlog/final-step-append-drops-workflow-step-pass-output.md` (reported
    by step 2, unconfirmed): a final-step pass that appends steps settles with a revision whose
    `definitionRevisionCommitted` is recorded after it, so the resolver drops that pass's
    workflow-step output.
- **Round 7 — I9 leftovers and I10 step identity (reviewed pass 8, 2026-11-30; `npm test`
  green, 9210 + 5077).** All four steps landed.
  - Revision-ordering bug confirmed and fixed (~eea3857ca): `recordSubWorkflowSettled` in
    `OutputHistoryManager.ts` commits the definition revision before appending the settle
    event; bug moved to `dev/bugs/implemented/`. Integration tests: a parallel group's two
    workflow-step lanes record one identical `parentScope`; a pass-2 final-step child receives
    pass 1 through `$parent:finalStep` (the old test only asserted `<= 1` pass).
  - Dashboard `$parent:` preview and token counts (~0fccf49ae): `PromptEditorSupportService`
    resolves through the client's viewed working file (`getViewFilePath`, queue fallback only
    for the panel or an addressed view) and `createPriorContextResolver`; drafts, roots,
    unscoped runs, file previews and errors keep `PARENT_OUTPUT_PREVIEW_NOTE` and 0 tokens.
    `useAttachmentTokenCount` sends parent refs only for a run-addressed view;
    `PriorContextMerge` accepts `{ parent }`. Narrow `PromptEditorOrchestratorPort`.
  - I10 (1) (~74cbd4f94): `WorkingFileManager` seeding keeps top-level `_runtime.stepId` and
    strips the rest; insert/append paths in `PromptQueue`/`WorkingFileManager` strip incoming
    `_runtime` so a copy mints a fresh ID. Audit: `RunSummaryCache` keys by run directory,
    history by workflow + run, nothing validates UUID shape. `editorTargetKey` takes the
    applied run address.
  - I10 (2)–(3) (~df34031ad): `positionalStepIds`/`withPositionalStepIds`/`stepKeyOfParentLink`
    in `StepIdentity.ts`, formats in `STEP_KEY_FORMAT` (`DashboardConstants.ts`). Applied in
    `WorkflowInstance.loadPromptFile`/`loadFromMemoryOrThrow` whenever a parent link is
    present (not in `SubWorkflowLauncher`, which the plan named); a step already holding an ID
    keeps it. The final step has no `stepId`; its key comes from `stepKeyOfParentLink`.
  - Deferred to round 8: integration tests for same-position replacement between runs,
    switching to an older run with the same step IDs, and an appended step in a live child;
    no integration test for ad-hoc group promotion's parent scope.
  - Filed (pass 8) `dev/bugs/backlog/antigravity-interactive-env-inherits-outer-statusline-vars.md`,
    reported by step 2: nested agy runs inherit the outer run's statusline env, which also
    fails one adapter test when `npm test` runs inside an agy step.
- **Round 8 — I5 child lineage per parent step (reviewed pass 9, 2026-11-30; `npm test`
  green, 9241 + 5077).** All four steps landed.
  - Repository (~d9d8a2737): optional `childLineages`/`parentLineage` on
    `WorkflowLineageDescriptor`; `WorkflowLineageRepository.resolveChildLineage` looks up or
    allocates under the parent descriptor lock (parent lock outermost), trusts an index entry
    only with a matching back-link, and publishes the index without bumping `revision`.
    `createLineage` writes `parentLineage` in the child's first descriptor write. Older-writer
    spread pinned.
  - Launch (~992072943): `WorkflowInstance.childLineageOptions` routes every parent launch
    (file, inline, queue, member, lane, final step) through
    `WorkingFileManager.createChildLineageDraftTarget`. Start reservation in
    `src/core/orchestration/ChildLineageReservation.ts`: resolve → refuse a live lock → take
    the runner lock under a pre-minted RunRef (`RunnerLockCoordinator.reserveLineage`) → refuse
    an active/paused latest run → rename/draft → `allocateRun(preferredRunRef)`. Refusal is
    `ChildLineageBusyError` under the step's `onFail`; an unused reservation is released
    (`releaseLaunchReservation`). A reused lineage's `workflowName`/`originalFile` follow the
    launched definition. Integration tests for file, inline, final step, parallel members,
    two-level chain, busy (live lock and paused) and mismatched back-link.
  - I10 tests (~f85b56ad8): same-position replacement, insertion/reorder, run-addressed
    output for two runs sharing step IDs, appended step in a launched child; `editorTargetKey`
    takes `WorkflowViewAddress | null`.
  - `launchContext` readers (~a57e58a9b): `readChildLaunchContext`/`readRunLaunchContext`
    (`src/core/orchestration/RunLaunchContextReader.ts`, purposes `RESOLVE`/`DISPLAY`; an
    imported run yields display only). Wired into `WorkflowInstance.readRunSourceDefinition`
    (restore, auto-load, file watch), D6 reattach in `SubWorkflowLauncher`, the
    orchestrator's view definition sources and run-addressed append, the reload assets
    warning and CLI `run append`. Runs without a context keep the descriptor fallback.
  - Deferred by the steps (now on the roadmap): a seeded **Re-run** of a child run is a root
    run and still reads the descriptor's latest `originalFile`; `RunBundleExporter` provenance
    and the dashboard's fresh-start Re-run still promote before taking the runner lock (only
    the child path was reordered).
- **Round 9 — Phase 2 history, part 2 (reviewed pass 10, 2026-11-30; `npm test` green,
  9279 + 5087).** All five steps landed.
  - Cascade trash and retention (~004f4a5a3): `trashLineage`, Clear all and the last-run
    delete move a parent's whole back-linked child tree into one entry (child items carry
    `parentWorkflowKey`); a live descendant refuses all of it. Collection and the live check
    run under the parent descriptor lock; the moves run after it (the lock file lives in the
    moved directory). A launch that loses the race fails with `ChildLineageDeletedError` and
    `resolveChildLineage` no longer recreates a trashed parent's directory. `pruneOldRuns` on a
    child lineage keeps a run whose `parentRun` names a non-settled parent run recording that
    exact `childRunRef`. Tests in `src/test/unit/ChildLineageLifecycle.test.ts`.
  - Selectors and CLI history (~0be11cf87): `selectorNamesLineage` skips lineages with
    `parentLineage` (exact keys still hit); `ctrlyoke history` indents children under a listed
    parent; `--json` adds `parentLineage` to the existing flat rows.
  - Dropdown (I13) (~9e115bfd4, ~8679d3db8): `RecentWorkflowEntry.parentLineage` (set only
    when the parent's index points back), nesting and the bubbled state in
    `src/utils/RecentWorkflowTree.ts`, disclosure in `WorkflowList.tsx`. The list stays flat on
    the wire and the client nests it (see Decisions).
  - "Started by" (cleanup 5) (~bd5949376): `RunSummary.parentRunName`, resolved per summary
    from the exact parent descriptor + manifest by `resolveParentRunName` (stamp-cached).
  - Direct continue (cleanup 4, I7) (~3103fca26): `restoreDirectChildExecution` and
    `claimChildRunForContinuation` (taken before the run changes, for D6 reattach too) in
    `executeContinuationAtRun`, used by the dashboard's `continueAtRun` and CLI `continue`;
    `launchContext.executionCheckoutRoot` added (optional, falls back to `executionRoot`).
  - Review fix (pass 10, ~0900d9470): `resolveParentRunName` passed its stamp paths in swapped
    order (harmless, both are required).
  - Found in review, queued for round 10: a refused continue of a **paused** child leaks the
    runner lock (`releaseUnstartedContinuationReservations` returns early for any active state,
    and a loaded paused run is `PAUSED`); the continuation claim does not refuse a trashed
    lineage (the start reservation does); the resident `resume()` path (dashboard Continue on
    a loaded stopped/failed child, `RESUME`/`RESUME_RUN`) still applies the top-level rule with
    no claim; append-and-continue appends before the claim; a failed child move mid-tree
    leaves the parent trashed and the child orphaned at top level (moves are no longer a
    single rename).
- **Round 10 — Phase 2 hardening, cleanup 6, Phase 3 design (reviewed pass 11, 2026-11-30;
  `npm test` green, 9292 + 5091).** All five steps landed.
  - Direct continue (~2ba7e1181): a refused continuation releases only the lock/lease _this
    call_ took (`restoreDirectChildExecution` reports the lease), never keyed on runtime
    status; `claimChildRunForContinuation` re-reads the descriptor after locking and refuses a
    trashed lineage with `ChildLineageDeletedError` (`continuedRunRef`), removing the
    recreated directory; a resident `resume()` of a stopped/failed child (restored launch
    context + parent link) routes through `executeContinuationAtRun`, and `resume()` now
    counts as an execution start; `RunLifecycleService.appendAndContinueAtRun` runs
    `assertChildRunContinuable` before appending (not atomic with the claim, see Decisions).
  - Trash and lifecycle (~1d38443ac): `moveLineageTree` rolls a tree's moves back in reverse
    order when a child move fails, so the lineage reports failed with nothing trashed;
    a failed rollback stops, logs, and `trashLineage` commits what moved. Kept lineages keep
    their viewers; restore refreshes child views; `pruneOldRuns` treats an `IDLE` parent
    with `currentIndex > 0` as resumable.
  - Seeded Re-run and auto-load (~8dd6dca1f): a seeded re-run of a child run records a
    parentless `launchContext` (source and trust paths only); an imported child refuses;
    `readChildLaunchContext` no longer requires `parentRun` (`ancestorPaths` is optional);
    `isIndexedChildLineage` is the single check for catalog nesting and startup auto-load.
  - Typed-path validation, cleanup 6 (~a0de51238): `NORMALIZE_SUB_WORKFLOW_STEP_FILE` gains
    additive `validationOnly`/`requestId`, answered by `SUB_WORKFLOW_STEP_FILE_VALIDATED`;
    400 ms debounce and blur, stale replies ignored, advisory only.
  - Phase 3 design (~01a3c9206): `dev/implemented/INLINE_WORKFLOW_PROJECTION_DESIGN.md`. Its
    amendments A–D are folded into "Editing an inline workflow in the dashboard" (see
    Decisions).
  - Review fixes (pass 11): a re-run of a seeded re-run dropped the context because the seed
    required `parentRun` on the source (~dc7180f64, test first); eight files from rounds 8–10
    were left unformatted (~066e43d91).
  - Found in review, queued for round 11: the last-run delete path
    (`RunLifecycleService.moveEmptiedLineage` callers) throws before `trash.commit()` when a
    tree move fails with a non-live error, so the run already moved into the batch is in the
    trash payload with no entry.
- **Round 11 — host projection core (reviewed pass 12, 2026-11-30; `npm test` green,
  9352 + 5093).** Steps 1, 2, 3, 4 and 6 landed; step 5 (design step 3b) landed a subset.
  - Last-run delete (~1f96f9b39): `moveEmptiedLineageAndCommitOnFailure` commits the batch
    and notifies before rethrowing a non-live tree-move error.
  - Address and dispatch (~2974dc67c): `InlinePath`, the INLINE arm,
    `WorkflowLineageViewAddress`, `inlinePathKey`/`parseInlinePathKey` (`StepIdentity.ts`),
    `STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR`; shared helpers in `src/utils/WorkflowViewAddress.ts`
    (`isLineageViewAddress`, `requireLineageViewAddress`, `parseClientLineageViewAddress`,
    `messageNamesInlineAddress`). Ten mutation methods go through
    `dispatchDefinitionMutation`; five other paths use `assertNotInlineMutation`. Reviewed
    behaviour-neutral for DRAFT/RUN.
  - Pure helpers (~098ddf26b): `src/core/InlineProjection.ts` (`projectInlineDefinition`,
    `toAuthoredInlineDefinition`, `resolveInlineWrapper`, `resolveInlinePath`,
    `replaceInlineWrapper`) and `layerInlineRoot` in the materializer. The projection flattens
    authored values directly instead of going through the execution normalizer, which would
    break the round trip (accepted).
  - Sessions and commit (~06fb8a7f5): `InlineProjectionRegistry`/`InlineProjectionService`,
    `OPEN_`/`CLOSE_INLINE_PROJECTION`, `INLINE_PROJECTION_COMMIT_FAILED`, the INLINE branch
    of `prepareDefinitionMutation`, per-base commit chaining, `replaceStepById`/
    `replaceStepByKey`/`replaceStepByKeyAtRun`, `buildMergedStepEdit`/`buildMergedFinalStepEdit`.
    Forbidden inline keys refuse a commit; `ensureHarnessAndModel` is ignored for projections.
  - Gate, partial (~7bd92d500): `INLINE_PROJECTION_ALLOWED_MESSAGES` and
    `INLINE_PROJECTION_ACTION_REFUSED`; the gate runs on `hasFrames`, so it covers an
    unaddressed chain. The `ViewDefinitionSource` port was not built, and the allow-list
    omits execution preview, token counts and prompt-editor support.
  - Lazy creation (~4c0c81443): pending frames with `STEP_KEY_FORMAT.PENDING_PREFIX`
    segments, one folded parent write, `INLINE_PROJECTION_FRAMES_COMMITTED`.
    `WorkingFileLoadOptions` lets opening/restoring/auto-loading a draft or run accept
    `steps: []` with an `empty-inline-workflow` warning; authored load, CLI validate, child
    launch, continue and seeded re-run still refuse with "No steps found".
  - Review fix (pass 12, ~82d71a164): dropped the `CHANGELOG.md` line for the gate, which no
    user can reach yet.
  - Found in review, queued for round 12:
    - **Lost update.** `session.baseRevision` is never compared; a commit checks only the
      client's (ledger-reconciled) expected revision, and `publishViewIdentity` hands other
      clients on the same wrapper the new revision without re-projecting their sessions. A
      second client then overwrites the first client's edit with its stale copy (positional
      segments make depth 2 worse). The two-client test asserts this.
    - `WorkflowInstance.replaceStepByKey`'s `finalStep` branch builds (and runs
      `assertStepMutable`) before taking the queue lock.
    - `classifyCommitFailure` matches `/revision conflict/i` on the message text.
    - `RunLifecycleService.refreshRunViewsForLineages` reloads INLINE viewers through
      `loadRunViewForClient`, which clears their frames and then throws; the client keeps an
      INLINE address with no frames, so the gate stops blocking Run.
    - `DashboardSettingsSync`'s guards check only for an INLINE address, so a property edit
      in an unaddressed pending chain seeds the parent's draft with the inline properties.
    - `messageNamesInlineAddress` ignores `CREATE_WORKFLOW_VARIANT`'s `source`;
      `clearInlineProjections` has no caller; the path-key join is re-implemented in three
      places instead of using `inlinePathKey`; `PromptFileParser` decides working-file
      leniency from the path alone, ignoring `refuseEmptyInlineWorkflows`.
    - Webview, for round 13: `route.ts:normalizeWorkflowAddress` turns an INLINE address into
      the base's DRAFT; `viewedRunLabel` says "Draft".
- **Round 12 — finish the host core (reviewed pass 13, 2026-11-30; `npm test` green,
  9378 + 5093).** Steps 1, 3 and 4
  landed; step 2 landed a subset.
  - Commit correctness (~18ecb9795): a committed inline edit is checked against the
    session's `baseRevision`, not the client's revision; a refused commit re-projects every
    committed frame of the client's stack. `finalStep` is resolved, checked and built inside
    the queue lock (`updateWorkingFileProperties` `resolveProperties`). Typed
    `RevisionConflictError` (`DefinitionRevisionConflictError`,
    `DescriptorRevisionConflictError`) in `RevisionPrecondition.ts`; `classifyCommitFailure`
    uses `instanceof`.
  - Address and path guards, partial (~b67b9678f): `messageNamesInlineAddress` checks
    `CREATE_WORKFLOW_VARIANT`'s `source`; `WorkflowVariantService.resolveSourceFilePath` and
    `RecentWorkflowCatalog.entryFilePath` refuse INLINE; `inlinePathKey`/`parseInlinePathKey`
    moved to `src/utils/InlinePath.ts` (validating segments) and used by host and webview;
    `clearInlineProjections` deleted.
  - `ViewDefinitionSource` port (~679c65f5f): `getViewDefinition(clientId)`; properties push,
    prior-context preview, token counts and file-ref validation serve the projection; Dry Run
    from a projection replies `WORKFLOW_ACTION_FAILED` with
    `INLINE_PROJECTION_PREVIEW_NOT_AVAILABLE`; the allow-list grew the read-only editor
    messages (typed `ReadonlySet<MessageType>`, `isInlineProjectionAllowedMessage`).
    `SAVE_PASTED_IMAGE` is allowed (temp attachment only); a client with frames may not write
    `trustedExternalRoots`.
  - Re-resolution and read-only (~493c50467): `INLINE_PROJECTION_VIEW` (frames, snapshot,
    revisions, `readOnly` with child-run link, `notice`, reserved `inheritedLayer`);
    `refreshLinkedViewers` after every commit and on run/draft/queue-state triggers, queued
    per base behind commits; read-only once the level-1 wrapper has started, link followed
    down the path; frames close on a removed wrapper, a moved positional segment or a
    removed base (`closeForRemovedBase` on history delete). Also fixed
    `refreshRunViewsForLineages` for INLINE viewers (step 2's item 1).
  - Not done, queued for round 13 step 1: the settings write path still seeds the parent's
    draft for a property edit in an unaddressed pending chain
    (`DashboardSettingsSync.handleUpdateWorkflowProperties` checks only the address); the
    frames-dropped → base-address invariant is not enforced in one place; `PromptFileParser`
    still decides working-file leniency from the path alone; the `if (draftPath)` guard in
    `InlineLazyCreation.test.ts` was removed but the resolver refusals of ~b67b9678f have no
    tests.
- **Round 13 — dashboard editing, first half (reviewed pass 14, 2026-11-30; `npm test`
  green, 9394 + 5172).** Steps 2, 3 and 5 landed in full; steps 1 and 4 landed subsets.
  - Host leftovers, partial (~fd21fdb24): `DashboardSettingsSync` skips the ephemeral seed
    when the client `viewsInlineProjection`; every frame drop goes through
    `InlineProjectionRegistry.removeStack`, which moves an INLINE view address back to the
    stack's base. Not done: parse-level strictness (`PromptFileParser` still decides
    empty-inline leniency from the path alone) and tests for the INLINE refusals of
    `WorkflowVariantService.resolveSourceFilePath`/`RecentWorkflowCatalog.entryFilePath`.
  - Projection view and inherited layer (~1effa30ae): `src/core/InlineInheritedLayer.ts`
    fills `inheritedLayer` (value + supplying level; `vars` gets one `fromDepth` for the
    map). New `_runtime.settingsDefaultedKeys` (see Decisions). Webview
    `messaging/inlineProjectionMessageHandlers.ts`: `uiStore.inlineFrames`, projection epoch
    in `workflowStore` (undo kept across re-publishes of the same frame), frames committed,
    commit-failure state, and `deliversWhileInlineProjectionOpen`, the one gate for parent
    pushes. `settingsStore` resolvers read the inherited layer (stored there, not in
    `uiStore`); omitted worktree resolves to `WORKTREE_MODE_SELECTIONS.INHERIT`.
  - Navigation (~7391f265f): `InlineProjectionBreadcrumb` + Back in the header; `Route.inline`
    round-trips; `viewedRunLabel`/tab title use the breadcrumb; `READY` restores a committed
    chain through `InlineProjectionService.restoreChain`; undo stash in
    `utils/inlineUndoStash.ts`, fed by `INLINE_PROJECTION_VIEW.ancestors` (each ancestor
    level's whole flat definition, sent after a commit).
  - Step editor, partial (~382abb05f): only the editor-draft stash/restore hooks in
    `editorStore`. The Source switch, `InlineWorkflowSummaryCard`, New/Edit inline workflow,
    and removal of the multi-step read-only branch and wrapped prompt/script/worktree
    controls are **not done**.
  - Restricted controls (~85476d0cb): `useIsViewingInlineProjection`; Save/New/Run hidden and
    a disabled Test run placeholder; inherited source notes, "Parent's checkout",
    read-only trusted roots; `InlineProjectionBanners` (read-only with child-run link,
    dismissible commit failure); read-only frames lock the panels and undo/redo.
  - Found in review, queued for round 14: **a projection cannot queue a new step.** The
    editor footer's Queue sends `EXECUTE_PROMPT`, which is not in
    `INLINE_PROJECTION_ALLOWED_MESSAGES` and whose host method
    (`WorkflowOrchestrator.executeEphemeralPrompt`) calls `assertNotInlineMutation`; step 5
    disabled the button. The design's dispatch list ("the append paths") meant to cover it.
    Also unaudited: other dashboard surfaces (output pane run actions etc.) that may still
    send a refused message from a projection.
- **Round 14 — dashboard editing, second half (reviewed pass 15, 2026-11-30; `npm test`
  green, 9408 + 5192).** Steps 1, 2, 3 and 6 landed in full; steps 4 and 5 landed subsets.
  - Host leftovers (~e535a46d4): `PromptFileParser` honours `refuseEmptyInlineWorkflows` at
    the parse layer (execution parses strict, working-file views lenient); tests for the
    INLINE refusals of `WorkflowVariantService.resolveSourceFilePath` and
    `RecentWorkflowCatalog.entryFilePath`.
  - Queue inside a projection (~93dc78274): `EXECUTE_PROMPT` queue actions go through
    `dispatchDefinitionMutation`'s `inline` arm (`buildEphemeralWorkflowStep`, lazy first
    write included); run actions refused. One request-level gate,
    `isInlineProjectionAllowedRequest`, and `queuePositionForAction` single-sources the
    action → position map. Hidden in a projection: steer targets, Set Start Position /
    Discard Continuation, workspace file Run/Load/Queue items, Dry Run's Run and host-side
    Export, Ctrl+Enter run.
  - Step editor (~24a2ff4fd): File | Inline switch without prompt/script or worktree
    controls; **New inline workflow** (pending open with `wrapperFields` and placement),
    `InlineWorkflowSummaryCard` with **Edit inline workflow →** or the child-run link;
    `InlineSubWorkflowEditorShell` is `{ definition? }`; the multi-step read-only branch and
    `getEditorContentKind` are gone. `utils/inlineWrapperEditor.ts` decides what the editor
    shows on Back (the committed wrapper, the unchanged draft, or the parent's current
    definition).
  - Nested Dry Run from a projection, host half only (~30f5c5d20):
    `InlineProjectionService.materializedPreviewDefinition` layers each frame through
    `layerInlineRoot`; an omitted worktree previews as the parent's checkout. Not done:
    `InlineChildPreview` segment and the modal's **Edit inline workflow →**; host assertions
    for inherited harness/model/vars and no worktree at depth 1/2; unaddressed pending
    frames.
  - Multi-client tests, subset (~675155278): shared-wrapper re-projection and per-client
    close/unregister in `InlineProjectionReresolution.test.ts`. Not done: router-level
    commit-failure isolation, duplicate-socket close, `READY` restore, parent-side edit by an
    outside client.
  - Docs (~fe624be70): "Editing an inline workflow" in `docs/workflows/sub-workflow-steps.md`,
    Dry Run inside a projection in `docs/guide/dry-run.md`, CHANGELOG folded into the
    unreleased inline entry; stale single-step wording corrected.
  - **End-to-end Playwright pass (pass 15, onboarding dev host)** confirmed New/Edit, two
    levels, breadcrumb/Back, summary card, inherited notes, "Parent's checkout" and Dry Run
    Step inside a projection. Bugs found, queued for round 15:
    1. Global settings inside a projection hang on "Loading settings…": the settings
       messages are refused and the webview has no handler for
       `INLINE_PROJECTION_ACTION_REFUSED` (host logs "Unknown message type"). About nine
       more refusals fire in ordinary projection use (on open, on step-type switch, on
       Back); the refusal log doesn't name the refused type.
    2. Undo/Redo stay disabled after queueing a step inside a projection (a property edit
       enables them).
    3. Reloading inside a committed chain lands on the parent; `READY` restore does not
       reopen it.
    4. Entering a projection keeps the wrapper's step-editor draft (Workflow / Inline / New
       inline workflow), so Queue is disabled until the type is switched back.
    5. Minor: the breadcrumb names a wrapper "Step 2" where the step list says "Inline
       workflow", and the numbering changes after reload.
- **Round 15 — editing fixes (reviewed pass 16, 2026-11-30; `npm test` green, 9429 + 5201).**
  All five steps landed; steps 4 and 5 left test gaps.
  - Message classification (~83b2939d0): `INLINE_PROJECTION_MESSAGE_POLICY`
    (`DashboardConstants.ts`) classifies every handled client message as `served`,
    `workspaceGlobal`, `conditional` or `refused`; the router's dispatch table is keyed by
    `ClientMessageType`, so an unclassified handler fails typecheck, and an unknown type is
    refused at runtime. `isInlineProjectionAllowedRequest` remains the one predicate.
    Refusals are logged with their type and shown as a toast
    (`INLINE_PROJECTION_UI_TEXT.ACTION_REFUSED`). `InlineProjectionService.applyEdit`
    refuses an edit that adds steps past the effective `maxSteps`. The `CHANGE_HARNESS`
    family is allowed: it writes global settings only (checked in review).
  - Undo, editor, labels (~10d55747e): a same-frame re-publish that changes content records
    one undo entry (`recordInlineRepublishEdit`, shared `undoableStatesEqual`); a new level
    resets the step editor; crumb labels use the step's name or `getWorkflowStepDisplayText`.
  - Reload restore (~874f773ac): the hosted shim's `READY` now carries `inline=` as an
    INLINE address. New `InlineProjectionRouterMultiClient.test.ts` (restore at depth 2,
    stale path, commit failure isolation, disconnect, outside delete/reorder) and a
    duplicate-socket test in `CtrlYokeHostedServer.test.ts`.
  - Dry Run (~b39d877fc): `InlineChildPreview.segment`; the modal's **Edit inline workflow →**
    for an unstarted wrapper one level below the current view (deeper entries omit it).
    Not done: host assertions for inherited harness/model/vars and no worktree at depth 1/2,
    and a preview from a projection under an unaddressed new workflow (the preview path
    requires a workflow address before it asks the projection service).
  - Convert a saved step (~a082312e9): `placement: { replaceSegment }` through the existing
    revision-checked `commitInlineWrapper` (level 1, keeps the step's ID) or
    `replaceStepById` (deeper). Tests cover a draft at depth 1 and 2 only; a pending run
    step, a started step and a stale revision are untested.
  - **Playwright pass (pass 16, onboarding dev host):** A (fresh editor, Queue, Undo/Redo),
    D (settings load, zero refusals in ordinary use), E (Dry Run Edit) and F (convert) pass.
    Found:
    - Reload with a token-only URL still landed on the parent: `routeForHistory`
      (`browserNavigation.ts`) stripped the implicit recent workflow, `inline` included.
      Fixed in review (~bdd9038a6, Vitest).
    - The parent's step-list row for a wrapper shows a stale summary ("Inline workflow: 2
      steps" when the definition, the crumb and Dry Run all show 3), even after a reload. A
      single-step nested wrapper row shows "Inline workflow" where its crumb says "Inline
      workflow: 1 step". Queued for round 16.
- **Round 16 — editing leftovers and Test run host start (reviewed pass 17, 2026-11-30;
  `npm test` green).** All four steps landed; item 2's unaddressed-preview part was deferred.
  - Wrapper labels (~add9fa7aa): the stale row came from the row title using the inline
    definition's inner `name` (`getSubWorkflowDisplayName`), which can hold an old summary
    and is saved with the definition, hence surviving a reload. The row now uses
    `getWorkflowStepDisplayText`, the same helper as the crumb (`wrapperLabel`). The step
    also made every single-step shorthand read "Inline workflow: 1 step", which hid a lane's
    prompt in its row, in MCP `workflow_status`/`read_output` previews and in CLI history.
    **Fixed in review** (pass 17 commit): a single-step shorthand shows its own prompt or
    script (an empty one falls back to the count); only a full definition is summarized.
  - Conversion and preview tests (~1ecd7fdf0): pending/started/stale-revision conversion of
    a RUN step; a converted run step now keeps its `_runtime` (it lost `stepId`); preview
    inheritance of harness/model/vars at depth 1 and 2 with no worktree preview. **Deferred:**
    preview of a pending chain under an unaddressed new workflow; the preview result
    contract requires a non-null address and the store derives a key from it.
  - Test lineages (~80e1fed6e): `testRunOf`/`testRunLineages`; `resolveChildLineage` and
    `resolveTestLineage` share one `resolveIndexedLineage` over a `HIDDEN_LINEAGE_INDEXES`
    table; `collectChildLineages` follows both indexes, so trash/restore/Clear all/live
    refusal cover test lineages; selectors, catalog and auto-load skip indexed test lineages;
    `global_status`/`ctrlyoke status` rows carry `testRunOf` with a "Test run of <root> ›
    <raw path segments>" label (no step names host-side); `ctrlyoke history list
--include-tests`. Test lineages have no `parentLineage` and prune by plain
    `runs.maxRuns`. **Deferred:** hiding test lineages in the dashboard history search
    index; `AddressedPriorContextResolver` refusing a test lineage given by exact key as a
    `priorContext: { workflow, run }` source.
  - Launcher (~efc3ad476): `InlineTestRunLauncher.launch({ address,
expectedDefinitionRevision })` with typed `INLINE_TEST_RUN_REFUSAL_REASONS`;
    `InlineChainMaterializer.materializeInlineChain` folds from the base's authored root
    (not the live session, so it does not reuse `materializedPreviewDefinition`);
    `waitForRunIdentity` shared with `SubWorkflowLauncher`; `prepareDefinitionMutation`
    refused DRAFT/RUN edits addressed to a test lineage (removed after Nathan's answer, see
    Decisions "Test runs are ordinary runs to edit (pass 17)"). Until round 17,
    `assertPlacementSupported` accepts only an own managed non-merging worktree. A
    `finalStep` wrapper materializes as pass 1. The test lineage is allocated before the
    reservation can refuse (harmless: a retry reuses it). **Not covered:**
    `testIsolation` on descendants; no caller yet.
- **Round 17 — Test run, rest (reviewed pass 18, 2026-11-30; `npm test` green, 9494 +
  5236).** Steps 2, 4 and 5 landed in full; steps 1 and 3 (both Codex `gpt-6.1-terra`)
  landed only small subsets, so anchoring and the reference parent scope carry over.
  - Anchoring groundwork only (~df23a3231): `launchContextHashOf` (canonical JSON) and an
    optional `launchContextHash` on the definition anchor, preserved when the anchor is
    rewritten. **Nothing writes or verifies it**; `readChildLaunchContext` still trusts the
    manifest, and `AddressedPriorContextResolver` reads `parentScope` directly.
  - Isolated checkout (~4daecd2bd): `resolveTestRunPlacement`
    (`InlineTestRunPlacement.ts`, pure rules in `src/utils/TestRunPlacement.ts`) replaces
    `assertPlacementSupported`; fresh managed worktree forced `merge: false, keep: true`;
    named worktrees never reused; a RUN base branches from the parent's live worktree tip,
    else `base`, else `HEAD` (spec wording fixed this pass); workspace placement needs a
    per-request `confirmWorkspaceCheckout` callback, else `CHECKOUT_NOT_CONFIRMED`.
    `testIsolation` is passed to every descendant by `SubWorkflowStepRunner` and
    re-read on continue. Descendants keep their authored `keep`; `worktree: false`
    descendants of a confirmed workspace test share that workspace. Review found no path
    that merges or touches the parent checkout. **Not covered:** Dry Run of an INLINE
    address shows no I11 placement.
  - Edit refusal removed (~e5744f365, Nathan's pass 17 answer); exact-key test lineage
    refused as `priorContext: { workflow, run }` (~a61fc10dc). **Not done:**
    `referenceParent`, its resolver path and their tests.
  - Host wiring (~640d4a1fc): `RUN_INLINE_TEST` (two-phase: a `needsConfirmation` result
    carrying the `$parent:` warning or workspace question, then a re-send with the
    acknowledgement), `LOAD_INLINE_TEST_RUNS`/`INLINE_TEST_RUNS_LOADED`,
    `INLINE_TEST_RUN_BADGES` pushed per viewed address (deeper tests bubble to the
    level-1 row), `findParentOutputReads` (`ParentOutputReads.ts`) shared with the parser
    warning, `createLauncherOwnedInstance`, history search hides test lineages, and tests
    that a viewed test run is editable via dashboard and MCP. Badge state for a test lineage
    this process never launched or listed reaches other clients only on their next
    navigation (accepted: test runs start from a dashboard host).
  - Dashboard UI and docs (~c708390db): enabled **Test run** button, confirmation modal,
    test-run list menu, `… › Test run #N` crumb (a client-side trail; Back reopens frames
    via `OPEN_INLINE_PROJECTION`), wrapper-row badge, `docs/workflows/sub-workflow-steps.md`
    Test run section, CHANGELOG. **Gaps:** a `finalStep` wrapper (drawn by
    `FinalStepFooter`) gets no badge; docs say `$parent:` always fails in a Test run
    (true until `referenceParent` lands).
  - Review findings for round 18 (subagent read, not yet reproduced): (1) concurrent
    `publishInlineTestRunBadges` calls can deliver an older result last, leaving a stale
    live badge; (2) the store's `launching` is cleared only by `INLINE_TEST_RUN_RESULT`, so a
    router failure (`WORKFLOW_ACTION_FAILED`) leaves the button stuck, and a late result after
    navigating away still opens the test run or pops the modal (no `requestId`/address check);
    (3) a half-finished Back (`pendingReopen` in `inlineTestRunNavigation.ts`) fires later
    when the user reopens that parent; (4) `confirmTestRunWorkspaceCheckout` awaits a native
    prompt inside the serialized `routeQueue`, freezing every client; (5) `TestRunPlacement`
    kinds are compared as bare literals; (6) `sentTestRunBadges`, `knownTestLineages` and
    `testLineageStates` are never pruned; (7) the test-run list cache is keyed by inline
    path only, not by base.
- **Round 18 — Test run completion (reviewed pass 19, 2026-12-01; `npm test` green, 9517 +
  5237).** Steps 1 and 2 (Claude) landed in full; step 3 (Codex `gpt-6.1-terra`) landed two
  of seven findings; step 4 (Codex `gpt-6.1-terra`) made no change.
  - Anchoring (~edd4b1d3a): every run-creation site (`promoteToNewRun`, `seedNewRun`,
    `RunMaterializer`) records `launchContextHash` (an absent context hashes as `{}`) in the
    definition anchor; `verifyLaunchContextAnchor` (`RunDefinitionAnchor.ts`) and
    `readVerifiedLaunchContext` (`RunLaunchContextReader.ts`) are the one read, used by
    restore, seeding, the orchestrator's addressed context and `resolveParent`. A rejected
    context reads as absent with one warning per run; `isRestoredTestIsolation` keeps
    isolation on for any rejection. Review (subagent, verified against the code) found no
    reader bypassing it.
  - Reference parent (~1ebfaae54): `launchContext.referenceParent` for a level-1 frame on a
    RUN base (`computeReferenceParentScope` in `SubWorkflowLaunchContext.ts`), read by
    `resolveParent` only for a manifest without `parentRun` in a test lineage, through the
    verified context. Descendants get `parentRun` = the test run, so their `$parent:` reads
    it. A `finalStep` wrapper gets a scope only while the run is in its final-step pass.
  - Robustness, partial (~1d2a74391, ~2581285d1): `TEST_RUN_PLACEMENT_KINDS` (finding 5);
    test-run lists keyed by the full view address, accepting only the pending reply
    (finding 7). Findings 1, 2, 3, 4 and 6 not done.
  - Review fix (pass 19, ~bd07ab41a): the docs said a `finalStep` test lacks a parent only
    "before any final-step pass has started" and that the test branches from "the default
    branch".
  - Found in review, queued for round 19:
    - **An older writer strips the hash and the run reads as tampered.** The anchor format
      stayed at version 1, and the released `writeAnchoredRunDefinition` rebuilds the anchor
      from known fields, dropping `launchContextHash`/`launchContextBaseline`. When a
      released CLI (or an unreloaded window) rewrites a new child run's anchor, the new build
      rejects its context: references fall back to the descriptor, `$parent:` fails, and
      `isRestoredTestIsolation` forces Test run isolation on a run that is not a test. See
      Decisions "Hash-less anchors (pass 19)".
    - A seeded re-run of a Test run drops `referenceParent`, so `$parent:` that worked in
      the test fails as parentless (spec silent; see Decisions).
- **Round 19 — Test run leftovers and Phase 4 helper (reviewed pass 20, 2026-12-01; `npm test`
  green, 9555 + 5247).** All six steps landed. Codex `gpt-6.1-terra` finished both of its
  small, one-or-two-finding steps, so that sizing works.
  - Hash-less anchors (~e6d80a4fb): an anchor without `launchContextHash` is trusted and
    `launchContextBaseline` is gone (old anchors carrying it still read). `isTestLineage`
    walks `testRunOf`/`parentLineage` (bounded at 64, cycle-safe; an unreadable ancestor
    counts as a test). `isRestoredTestIsolation` is the verified `testIsolation` OR the chain,
    and no longer follows a rejection. A seeded re-run of a test lineage keeps
    `referenceParent` and `testIsolation`. The latest tag's anchor writer has no
    launch-context fields at all, so it strips both, as the decision assumed.
  - Host robustness (~3153240b9, ~09b72fee3, ~2b3f171ff): per-client badge sequence; the
    workspace-checkout question is always a `needsConfirmation` reply (native prompt path,
    the router's `interactionPort` pass-through and `INLINE_TEST_RUN_CHECKOUT_CHOICES`
    removed); the three maps are pruned on unregister, settle and trash.
    **Fixed in review** (~fb3cd5d5d): a forced push (after navigation) that a newer
    unforced push superseded lost its force, so an unchanged list was never re-sent; and a
    settled, forgotten test lineage continued from its own run panel was never followed
    again. The winner now inherits the force, sequences come from one counter, and an
    untracked lineage that starts executing is checked once for `testRunOf`
    (`activeNonTestLineages` bounds the negative cache to executing lineages).
  - Launch failure and stale results (~2f6fda53f): the router replies to a failed
    `RUN_INLINE_TEST` with a REFUSED `INLINE_TEST_RUN_RESULT` carrying the `requestId`; the
    webview drops results for another request, and started/needs-confirmation results for
    an address no longer displayed; `launching` always clears. A started test whose result
    is dropped after navigation runs without telling the user (accepted; its badge shows).
  - Pending Back (~584024aab) and `finalStep` wrapper badge (~e6c8f7f60, shared
    `InlineTestRunBadge`). Test gaps (no case for an inline address of the same base keeping
    the pending reopen, the resubscribe reset, or a non-workflow final step showing no
    badge) go to round 20.
  - Dry Run placement (~abcb60032, ~f9b809936): additive `testRunPlacement` on the preview
    of an INLINE address, planned by `InlineTestRunLauncher.planTestRunPlacement` through
    `resolveChainTestRunPlacement`, which the launch path now shares; reads git only (real
    temp-repo tests assert no worktree or branch). Shown as a "Test run checkout" section
    in Dry Run Step's Summary. Planned from the committed parent, so an uncommitted frame
    or a started wrapper shows none. **Deferred (accepted):** the Command tab and per-step
    worktree badge still show the parent's checkout; nested preview entries carry no
    placement.
  - `buildInlineCopy` (~dd0455071, `src/core/InlineWorkflowCopy.ts`): source selection
    (`originalFile` that parses, else head minus `settingsDefaultedKeys`, else
    equals-today's-default with `defaultedKeysInferred`), authored shape via
    `buildAuthoredWorkflow`/`copyAuthoredInlineDefinition`, typed report
    (`droppedFileKeys`, `droppedTrustedExternalRoots`, `droppedDefaultedKeys`,
    `unresolvableReferences` with `UNRESOLVABLE_REFERENCE_REASONS`) or a typed refusal
    (`INLINE_COPY_REFUSAL_CODES`, including `definitionUntrusted` for a head changed outside
    ctrlyoke). `rebaseInlineDefinitionPaths` walks the whole definition; `./`/`../` stay
    definition-relative re-spelled from `targetBaseDir`, and a `null` target converts them
    to workspace/named-root spellings or reports them. `rebaseWorkflowStepPaths` also
    gained nested-definition walking and keeps a directory reference's trailing slash.
    No caller yet. See Decisions "Copy report and refusal (pass 20)".
- **Round 20 — Copy into inline (reviewed pass 21, 2026-12-01; targeted suites green, full
  `npm test` green apart from one load-related timeout in
  `subWorkflowHost.integration.test.ts` that passes on rerun).** All three steps landed.
  - Pass 20's own follow-up (~05cb61b6b): Test run lineage adoption during activity
    observation can no longer throw synchronously.
  - Host (~29ff21173): `buildInlineCopyFromFile` on the shared pipeline (refusals
    `fileNotFound`, `fileUnparseable`; a working file is unparseable);
    `COPY_INLINE_DEFINITION` → `INLINE_DEFINITION_COPIED` (always one reply carrying the
    `requestId`; refusal `requestRefused` for a stale address, a self-copy or a malformed
    request) through `InlineCopyService`, served inside projections. `targetBaseDir` is the
    directory of `getViewSourceDefinitionPath` (top-level parent's source), `null` for a
    dashboard-only parent; a file source resolves through `PromptFileResolver` against the
    same path. Writes nothing. The report types moved to `CtrlYokeTypes.ts` so the webview
    type graph stays free of core modules.
  - Dashboard (~4b1344945, ~b3b4e53a3): **Copy from existing…** (a `CustomSelect` over
    `uiStore.recentWorkflows`, allowlisted in the schema-path parity check) and **Inline a
    copy**; `inlineCopyStore` drops replies for another request, view address or editor
    target; `InlineCopyConfirmModal`; Confirm calls the new
    `editorStore.setSubWorkflowInlineDefinition` (dirty draft, so Save writes it). Docs
    section `#copying-into-inline` and a CHANGELOG bullet under Added.
  - Test gaps from round 19 (~9e7db847a): pending Back across same-base INLINE addresses,
    single listener after reset, no badge on a non-workflow `finalStep`.
  - **Fixed in review** (~4d10fd4ed): the confirmation showed the source file as an absolute
    host path (now workspace-relative inside the workspace), and the copy list included
    child lineages (now left out; see Decisions).
  - Known limit (accepted): a client viewing a projection under a never-saved new workflow
    has no view address, so both copy controls are disabled until the first save.
- **Round 21 — Refresh from source and Extract to file (reviewed pass 22, 2026-12-01; full
  `npm test` green, 9623 + 5278).** All four steps landed; Extract needs a fix round (22).
  - Refresh host (~288e0d024, ~7ad726ffb): `inlineCopySources` on the descriptor through
    `InlineCopyProvenanceService`; the step save (`UPDATE_PROMPT`/final step) carries
    `inlineCopy` (`record`/`clear`) and the host records only after the write commits, keyed
    through `resolveInlineWrapper` (carried `stepId` / `finalStep` / nested inline path).
    Served by `LOAD_INLINE_COPY_SOURCE` → `INLINE_COPY_SOURCE_LOADED` with `exists` and a
    label (a small request/reply because the record is written without a revision bump).
    Shared guards in `src/utils/InlineCopyProvenanceGuards.ts`.
  - Refresh UI (~8f4d3a9d4): **Refresh from <source>** on the summary card, through the copy
    request and confirmation with a "replaces … including edits" line. Docs and CHANGELOG.
  - Extract host (~b28764c2f): `InlineWorkflowExtract.ts` (pure build + report),
    `InlineExtractService.ts` (`EXTRACT_INLINE_DEFINITION` preview/commit →
    `INLINE_DEFINITION_EXTRACTED`), exclusive-create (`wx`) write inside the workspace,
    revision check before the write, byte-identical rollback, provenance cleared, served in
    projections. Save As and Extract share `serializeWorkflowDocument`.
  - Extract UI (~ca7324fc0): **Extract to file…**, `inlineExtractStore`,
    `InlineExtractModal`; docs section and CHANGELOG bullet. Only two Vitest cases.
  - **Fixed in review** (~0f8b9287c): the modal compared the trust scope against a literal
    and showed its raw value.
  - **Found in review, queued for round 22** (code review by two reviewers, verified):
    1. Extract bakes settings defaults into the file for a working file without
       `settingsDefaultedKeys` (every pre-record draft); it must use Copy's
       `withoutSettingsDefaults` fallback.
    2. Extract bakes CLI `--var` values (merged into the working file's `vars` with no record)
       into a workspace file.
    3. Rollback deletes the file on any throw from the replacement, even one after the parent
       write landed.
    4. Approvals are rechecked only for a restricted trust scope; a secret-preflight error is
       reported as "no unapproved grants"; new `as unknown as` casts.
    5. UI: after a successful Extract the open editor still holds the inline draft, so
       **Update** writes it back over the file reference; Extract is enabled on a dirty
       draft but extracts the saved step; the commit reuses the revisions captured when the
       modal opened; the webview's own path proposal overrides the host's
       `proposeExtractTargetPath`; duplicated stale-reply helpers between `inlineCopyStore`
       and `inlineExtractStore`.
    6. Copy into a never-saved step (`EXECUTE_PROMPT`/insert) records no provenance, so the
       main way to add a copied lane never offers Refresh.
  - **Playwright pass deferred.** The hosted dev dashboard was started and reached, but the
    pass was not run against code with the confirmed Extract bugs; it moves to round 22's
    review.
- **Round 22 — Extract fixes, new-step provenance, queue entry points (reviewed pass 23,
  2026-12-01; full `npm test` green, 9654 + 5291).** All five steps landed; a fix round (23)
  follows from the code review (two reviewers, host and dashboard, findings checked).
  - Extract host (~1c1a8a25e): Extract shares Copy's `withoutSettingsDefaults` (report
    `droppedDefaultedKeys`, `defaultedKeysInferred`; `settingsDefaultsUnrecorded` removed);
    `mergeCliVarsIntoWorkflow` records `_runtime.cliVarNames` (schema description added,
    additive) and Extract excludes them, falling back to the original file's `vars` for an
    unrecorded working file (`droppedVars`); rollback deletes the created file only while
    the wrapper still holds the inline definition and the file is byte-identical
    (`createdFile.removed: false` otherwise); inherit-scope pending roots;
    `secretGrantsChecked: false` when the secret preflight throws; casts removed
    (`PromptFileWithRuntime`, `cliVarNamesOf`).
  - Extract UI (~01daf9976, ~943d19c7c): after commit the editor holds a clean File draft
    with the new reference; Extract disabled on a dirty or differing draft; mutation read at
    confirm; first preview sends no `targetPath` (host proposal used); shared
    `inlineRequestContext.ts`; Refresh and Extract disabled while the other is pending; new
    report fields shown.
  - New-step provenance (~1311a9dad): `EXECUTE_PROMPT` carries `inlineCopy` after a
    confirmed copy; `InlineCopyProvenanceService.recordNewStep` diffs the addressed queue's
    `stepId`s before and after the append and records only for exactly one new step. Save
    and new-step paths share `readInlineWrapperScope`; steps inside a projection are keyed
    positionally (`p<n>`, `p<n>.<m>`), which is what the read side already used.
  - Queue entry points host (~f1914da15): `APPEND_INLINE_SUB_WORKFLOW` (classified refused
    in projections, beside `APPEND_FILE`); file and inline appends share
    `appendSubWorkflowForClient` and `WorkflowInstance.appendSubWorkflowStep`; refusals go
    through `WORKFLOW_ACTION_FAILED`; provenance recorded after the append commits.
  - Queue entry points UI (~52eed3076, ~c838bde05): `useSubWorkflowChooser` in front of the
    file picker for the three dashboard queue actions (panel and hosted); the list is
    `useCopyWorkflowOptions`' filter shared with **Copy from existing…**; `inlineCopyStore`
    gained a queue-target mode; Confirm posts `APPEND_INLINE_SUB_WORKFLOW` with the mutation
    captured when the chooser opened. Docs paragraph and CHANGELOG clause.
  - **Found in review, queued for round 23:**
    1. Extract replaces dashboard-edited vars on almost every lineage: `cliVarNames` is
       written only when `--var` was given, so "no record" (which Extract reads as a
       pre-record file) is the normal case, and Extract takes `vars` from the original file
       and drops dashboard-added names. The pinning test
       (`InlineWorkflowExtract.test.ts` ~:347) encodes the bug.
    2. Copy's head fallback (no parseable original file) ignores `cliVarNames`, though the
       schema description promises a copied workflow never carries them.
    3. Extract drops CLI-supplied names silently (not in the report), and a name later
       re-authored in the dashboard stays excluded forever (`settingsDefaultedKeys` unmarks
       explicitly written keys; `cliVarNames` does not).
    4. `APPEND_INLINE_SUB_WORKFLOW` accepts a non-object `definition` (a string passes
       `inlineWorkflowErrors` as a file reference and is queued unparsed); validation passes
       `outerTemplate = false` even for a template parent.
    5. Run of a new copied step on an idle draft records nothing (the draft is promoted and
       the re-read hits ENOENT); the commit message claimed Run records.
    6. Dashboard: two queue confirmation modals can open at once (`confirming` is local to
       each `useSubWorkflowChooser` instance; `WorkflowControls` and the switcher's context
       menu each mount one); closing a sub-workflow step editor calls the global
       `inlineCopyStore.dismiss()` and cancels a queue copy (and `requestQueue` overwrites a
       pending editor copy); the chooser stays open, filtered for the old view, after
       navigation; Extract's Confirm commits with the revision current at click time, so it
       can write content that differs from the previewed report (capture it with each
       preview instead); `inlineCopyStore` re-implements address matching instead of using
       `inlineRequestContext`; no loading state while recent workflows load.
    7. Vitest gaps: queue flow (Confirm disabled on blocking references, refusal shown,
       editor/queue outcome isolation, hosted path, dismissal); Extract (differing-draft
       disable, Update after commit sends the file reference, mutual pending disable, the
       proposed path filling the input).
    8. A projection's new-step key is found by diffing `stepId`s, which is right only for an
       append at the end: projections re-key positionally after each commit, so a mid-queue
       insert (if the step editor's Next can reach one inside a projection) records onto the
       last step, and inside parallel groups records nothing. Verify reachability; if
       reachable, key the new step from its insertion position.
  - **Playwright pass (done this pass, hosted dev dashboard, onboarding mode, script-only
    workflows).** Inline editing, Test run, Copy from existing + Refresh, Extract (proposed
    path beside the parent; written file has no `_runtime`; Update keeps the reference), the
    queue chooser (Queue as Sub-workflow… and Queue Workflow to Run Next…) and read-only
    after start all work. Found, queued for round 23 (items 9–13): right after Extract, the
    step editor showed a blank Prompt editor; when a live run completed, a started step's
    card kept **Edit inline workflow →** until reload; the breadcrumb root read "Parent", not
    the workflow's name; a started step's card still offered **Extract to file…** and
    **Refresh from X**; **Copy from existing…** was disabled with no title when the project
    had no other workflow. Unrelated, filed as
    `dev/bugs/backlog/workflow-files-api-fails-in-ignored-dir-of-parent-repo.md`.
- **Round 23 — review and Playwright fixes (reviewed pass 24, 2026-12-01).** All three
  steps landed; review found no correctness bugs, only a constant cleanup (below).
  - Host (~e2bb4c425, ~f14c2a025): every working file and new run records
    `_runtime.cliVarNames` (`[]` without `--var`); only a missing key takes Extract's
    original-file fallback. `applyWorkflowPropertyWrites` unmarks the `vars` names a write
    changes (the dashboard posts the whole map, so unchanged names stay marked); the
    working-file flush records only CLI names whose value that flush changed, so it cannot
    undo a dashboard unmark. Copy's head fallback and Extract share
    `recordedCliVarNames`/`withoutCliVars` (`InlineWorkflowCopy.ts`) and report
    `excludedCliVars` (names only), shown in both modals. `APPEND_INLINE_SUB_WORKFLOW`
    refuses a non-object definition and validates with `outerTemplate` from the addressed
    parent (`isTemplateWorkflow` in `PromptFileParser.ts`, also used by `mcp-server.ts`).
    `recordNewStep` re-reads the lineage's `latestRunRef` when Run promoted the draft
    (tested at the resolution step, no end-to-end promotion test). Item 8 was reachable
    (Queue Next inside a projection): projection inserts are keyed by content position
    (`QueueSnapshot`, `insertedStepIndex`); lineage queues keep the `stepId` diff.
  - Dashboard stores (~b598d6435, ~ba2e32b70): the queue confirmation modal renders only in
    the chooser instance that owns it (`useId` owner on the pending request); editor and
    queue copy requests refuse each other instead of overwriting, and dismissal is
    target-scoped; the chooser closes and drops a queue copy when the displayed view
    changes; Extract commits with the mutation captured at preview time;
    `matchesInlineAddress`/`isCurrentInlineTarget` split out of `inlineRequestContext`;
    `useCopyWorkflowOptions.ts` renamed `copyWorkflowOptions.ts`; loading text in the
    chooser. **Deferred:** most of the item-7 Vitest gaps (queue Confirm disabled on
    blocking references, queue refusal shown, editor/queue modal isolation, hosted chooser
    → `APPEND_INLINE_SUB_WORKFLOW`, Extract differing-draft disable, Update after commit
    sends the file reference, Refresh/Extract mutual pending disable, host-proposed path
    filling the input).
  - Card and editor (~75071edc3): Extract's commit reply is accepted when the host's
    snapshot cancelled the edit first, and the editor re-enters the step on the File form
    in either order (`reselectCommittedStep`); the card treats any non-pending live status
    as started (`hasStartedLive`), and `SUB_WORKFLOW_SETTLED` merges the child key, run ref
    and times into a queue step; "This step is running…" while no child link exists yet;
    breadcrumb root (inline and Test run) uses the workflow's name (`inlineRootLabel`);
    Extract and Refresh on a started step carry the read-only title; Copy from existing
    with no other workflow has a title. **Deferred:** the Copy flow may have Extract's
    snapshot-cancels-edit exposure; a final step's `SUB_WORKFLOW_SETTLED` is not merged
    live; the child key is not pushed at launch, so a running step has no child link
    until it settles.
  - **Fixed in review** (pass 24 commit): `inlineCopyStore.dismiss` took bare
    `"editor"`/`"queue"` literals and compared with `FINAL_STEP_PHASES.QUEUE`; it now uses
    `INLINE_COPY_TARGETS`.
- **Round 24 — leftovers and release wording (reviewed pass 25, 2026-12-01).** All five
  steps committed; four delivered, the audit only started.
  - Dashboard tests (~c50d00b89): round 23's deferred Vitest gaps in `InlineCopy.test.tsx`
    and `InlineExtract.test.tsx`. Copy and Refresh have no snapshot-cancels-edit exposure:
    their confirmation only changes the unsaved draft (no host write); queue confirmation
    writes but fills no editor draft.
  - Live child identity (~509bfc21d): `SubWorkflowStepRunner` calls
    `announceSubWorkflowChildLaunch` (`SubWorkflowChildLaunchNotice.ts`) once the child's
    identity is recorded: a queue step gets a RUNNING `updateStepStatus` with the identity in
    `details`; a final step repeats its status with new optional `details`
    (`FinalStepStatusDetails`) on `FINAL_PROMPT_STATUS_CHANGED`, threaded through every
    sink. `mergeSubWorkflowRuntime` (webview `utils/subWorkflowRuntimeMerge.ts`) serves both
    that push and `SUB_WORKFLOW_SETTLED`, so a final step's settle merges live too; the
    pending note reads the final step's live status. Accepted gaps: a dashboard opened
    mid-run sees no child link until the child settles or the view reloads; a final step's
    live `startedAt` is the dashboard's clock until reload; on a later final pass the card
    keeps the previous pass's `startedAt`/`completedAt` until reload (the link itself
    updates).
  - Unaddressed Dry Run (~f5f17f7a7): with no view address but a projection, the preview is
    built from the projection alone (instance state, source path and Test-run placement
    ignored) and returns `address: null`; the preview store skips revision tracking for it.
    Round 16's "the preview result contract requires a non-null address" and round 15's
    "the projection gate omits execution preview" are no longer true. Deferred: Test run
    of an unaddressed chain was not examined.
  - Wording and docs (~d84d40114): `describeInvalidInlineDefinitionAt` names what an inline
    definition may hold, and a bare `parallel` root gets its own message; schema
    description and completion hover fixed (`schema:update` run);
    `sub-workflow-steps.md`, `yaml-format.md`, `mcp-tools.md`, the tech-support agent and
    `ctrlyoke-syntax` skill updated; `workflow-orchestrator.agent.md` was still correct.
    `CHANGELOG.md` `[Unreleased]` folds 13 per-fix bullets into the inline entries.
  - Acceptance audit (~507968aad): only a skeleton.
    `dev/backlog/INLINE_WORKFLOW_ACCEPTANCE_AUDIT.md` lists 59 claims; 9 are cited as
    proven, 50 are `gap` meaning "not yet checked", and no tests were added. Round 25
    finishes it.
  - **Fixed in review** (pass 25 commit): `concepts.md`, `yaml-format.md` and
    `parallel-steps.md` still said a `parallel` group holds only prompt or script steps;
    they now include workflow steps and link the lanes section.
- **Round 25 — acceptance audit (reviewed pass 26, 2026-12-01).** All four steps committed;
  the audit now has 53 of 59 rows `proven` with a cited assertion, 6 `gap`, no `bug`.
  - Authoring and parent scope (~deb5530fd): new tests for file/template roots through
    `validateAndNormalize`, inline parallel topology through `exportRunBundle`, the inline
    section in generated schema docs, and the MCP boundary (`append_step`/`edit_step`
    refuse an agent-added `$parent:` token; an author's selector survives an edit).
  - Lazy creation and editor (~2434ee9d1): switch and disconnect discard an untouched chain,
    backing out of level 3 then editing level 2, undo at depth 2 through the inline address,
    and a dashboard-only copy/extract round trip.
  - History slice (~b4240c784, Codex): only the retained-draft race was extended; prune,
    trash/restore and protected descendants cited. Six rows left `gap` (newer head,
    nested move/replace, source and parent identity across file/inline switches,
    mixed-version readers/writers). It found the move/replace acceptance check contradicted
    the accepted positional trade-off; fixed in the spec this pass (below).
  - Unaddressed Test run (~7e7a07f37): it already behaved well. The dashboard disables Test
    run with a "make an edit first" title and sends nothing; the host refuses a request
    without a current address. Added a host test that a stale request writes nothing.
  - **Fixed in review** (pass 26 commit): the History slice acceptance check now states the
    positional trade-off (a move or replacement remaps history only within the same parent
    step's child lineage) instead of forbidding it; two passages pass 25's formatter had
    mangled (the round-22 Playwright list and the `APPEND_INLINE_SUB_WORKFLOW` payload) are
    rewritten as prose.
- **Round 26 — close the History slice audit (reviewed pass 27, 2026-12-01; full `npm test`
  green, 9691 + 5318).** Both steps committed (Claude Sonnet); the audit is complete: all
  59 rows `proven`, no `bug`.
  - Newer head and nested remap (~60d82eb08): a direct continue of an older child run
    holds the lineage while a newer head exists; the stopped parent's reattach and a later
    parent launch are both refused and the head's run file and manifest stay
    byte-identical. Swapping and replacing lanes inside a file child keeps `p2`/`p3` on
    the same nested lineages, creates no lineage, and renames them after the latest
    definition. The reattach is refused as "cannot start a new run" (not "cannot
    continue") because the stopped parent's child is no longer the head, so D6 falls back
    to a new launch; that is correct.
  - Switch identity and mixed versions (~605baa3b1): stop, switch the step file↔inline
    with `updateStepAtRun`, continue; the old child run keeps its own
    `launchContext` source/trust paths and `parentRun`, in the same child lineage. Older
    spreading writers keep `childLineages`, `inlineCopySources` and `testRunLineages`; a
    newer descriptor refuses the child-lineage and copy-source writers. A `finalStep`
    file↔inline switch is not tested (queue steps only).
  - **Playwright pass (pass 27, hosted dev dashboard, onboarding mode, script-only
    workflows).** Pass: a queue step's live child link and "Started by" header; breadcrumb
    root uses the workflow's name; read-only card and editor after start (Extract disabled
    with a title); unaddressed chain (Test run disabled with "Make an edit first…", Dry Run
    previews without writing); Copy from existing (disabled with a title when there is no
    other workflow; child lineages not listed), Refresh after queueing, Extract
    proposing a sibling path and leaving the editor on the File form. Found, queued for
    round 27: a `finalStep` sub-workflow's card shows no child link while running and is
    labelled with its inner script instead of the step's name; the unaddressed-chain Dry
    Run reported permission mode `none` and "Sandbox off" where the addressed draft
    reported the harness setting's `dangerouslyAllowAll`; **Edit inline workflow →** on a
    copied, not-yet-queued step is disabled with an empty title; the shared `stepOnFail`
    schema description says "the script fails or returns is not matched" on workflow
    steps. Filed outside this plan: `dev/bugs/backlog/script-steps-shown-with-harness-and-model.md`
    and `dev/bugs/backlog/onboarding-dev-host-blocked-by-worktree-lease.md`.

- **Round 27 — Playwright findings (reviewed pass 28, 2026-12-01; full `npm test` green,
  9692 + 5323).** All three steps committed (two Claude Sonnet, one Codex terra).
  - Final-step card (~bf627453a): the queue row's child-run derivation moved into
    `useSubWorkflowStepCard` (with `useDisplayedStepName` and `OpenChildRunButton`), used by
    both the queue row and `FinalStepFooter`; a workflow final step is titled by its name and
    shows its child state and **Open run** in the footer's expanded details. The collapsed
    bar still reads "Final Step" (accepted, as for other final steps).
  - Unaddressed Dry Run (~73f8feb63): no code change. The unaddressed chain already resolves
    exactly like an inline frame opened on a loaded draft (test added); the Playwright
    difference was the top-level draft's settings-seeded root, which an inline child does
    not inherit (`authoredWorkingRoot`). **Review found the real gap behind it**: a launched
    child seeds its own root from settings (`PromptFileLoader.populateSettingsDefaults`,
    including `toolPermissions`), while the inline preview's defaults
    (`SettingsPropertyResolver.createDefaults`) leave `toolPermissions` undefined, so every
    inline preview (addressed or not) shows no permission mode where the child will run
    with the settings mode. Queued as round 28.
  - Polish (~d09dfa3e6): disabled **Edit inline workflow →** always has a reason (props
    require one); `stepOnFail` reads "when the step fails" (`schema:update` run).
  - **Fixed in review** (pass 28 commit): removed a `### Changed` CHANGELOG bullet for the
    unreleased inline editor and a description-only wording fix.

- **Round 28 — inline preview permission parity (reviewed pass 29, 2026-12-01; full
  `npm test` green, 9695 + 5323).** One step committed (Claude Sonnet).
  - ~61d1fd8f9: `withInlineChildSettingsDefaults` (`src/core/InlineChildSettingsDefaults.ts`)
    overlays what `PromptFileLoader.populateSettingsDefaults` seeds onto the preview
    _defaults_ (never the root), used by the nested `subWorkflow.nested` preview and by an
    open inline projection's Dry Run (`WorkflowOrchestrator.previewDefaults`). Five keys
    had the mismatch: `toolPermissions`, `endCondition`, `preCondition`, `errorBehavior`,
    `hooks`. Top-level previews and the `authoredWorkingRoot` rule are unchanged; an
    authored value at any higher layer still wins (tested). The round-27 test now expects
    the settings mode.
- **Closing review (pass 29, hosted dev dashboard, onboarding mode).** Pass: with the
  settings mode `dangerouslyAllowAll`, the workflow Dry Run's nested inline steps and
  **Dry Run Step** inside the open inline frame both show `dangerouslyAllowAll`; a running
  `finalStep` workflow step's footer is titled by its name and shows RUNNING with
  **Open run →**; an unstarted inline step's **Edit inline workflow →** is enabled.
  **Fixed in review** (pass 29 commit): the child-state badge and **Open run →** touched
  with no gap on both the final-step footer and the queue card (`mr-2`, as the Test run
  badge already had). The onboarding host still needs `git init` in its workspace and
  `Security.setIgnoreCertificateErrors` in Playwright for the self-signed certificate;
  `STARTUP_COMPLETE` never arrived, so the overlay cleared only on its 45 s safety timeout
  (dev-host only, not investigated).

### Next

**Complete (pass 29, 2026-12-01).** Every phase has landed, the acceptance audit (rounds
24–26) proved all 59 acceptance checks with cited tests, and the Playwright findings from
passes 27 and 29 are fixed. Nothing is queued. Follow-ups filed outside this plan:
`dev/bugs/backlog/script-steps-shown-with-harness-and-model.md` (still visible in the Dry
Run: an inline script step lists a harness, model and session) and
`dev/bugs/backlog/onboarding-dev-host-blocked-by-worktree-lease.md`. Moving this plan to
`dev/implemented/` is left to Nathan.

### Decisions

- **No schema version bump for the inline schema change.** `subWorkflowStep` is unreleased
  (no `v*` tag contains it), so reshaping its `workflow` arm needs no `schema:bump` or
  migration; released file roots must stay valid, which round 2 pins with fixtures.
- **Steps run on Codex and Copilot CLI in headless mode**, so every queued step runs its gate
  in the foreground (no background waits) and commits before ending its turn.
- **A group member may not read a child the attached run started from a final-step pass**
  (cleanup 8). The group runs in the queue phase, so no final-step child can be "before" it.
- **Template harness placeholders inside inline definitions (pass 3).** Round 2's inline
  wrapper rejects a `{placeholder}` harness everywhere, but the schema cannot see whether the
  outer file is a template. Decision: the inline schema admits the placeholder pattern, and
  the parser hard-rejects an inline `{placeholder}` harness unless the outermost file has
  `_templateMeta`. Instantiation substitutes it like any other placeholder, and the
  instantiated file is then validated with the concrete rules. Not a released-file
  regression either way, since no released file can contain a sub-workflow step.
- **`SchemaDescriptions.ts` stays one inline level deep (pass 3).** It is keyed by path for
  settings/UI lookups only; editor hover resolves through the outline's object kind at any
  depth, which round 2 tests.
- **Duplicate reports for a forbidden inline root key are accepted** (Ajv's `not` and the
  parser's hard check), because the plan does not rely on closure.
- **Prompt diagnostics treat an inline definition as its own run** (round 2): a `$previous` in
  its first step is flagged, matching the child-run semantics.
- **Round 3 stall (pass 4).** The combined normalize + validate step ended on Codex
  (`gpt-6.1-terra`) without changing anything or saying why, and the three steps that built
  on it each found their prerequisite missing and correctly stopped. Two consequences: steps
  in a dependent chain are now sized smaller (normalization and validation are separate), and
  every prompt says to land a coherent, tested subset and report the rest rather than end
  with nothing. The `committed` end condition only checks a clean tree, so it cannot catch a
  no-op step; the reviewing pass checks each step's `gitOutcome`.
- **Accepted from round 3's last step (pass 4).** `edit_step` refuses a multi-step inline step
  with the lane guidance instead of the interim "unsupported" error; `laneOrPromptStep` returns
  prompt fields only for a real lane (managed worktree, no catalogs); the bundle analyzer now
  also bundles top-level parallel-member prompts, which it previously missed.
- **Single-step inline roots don't take `conditions`/`worktreePresets`.** The schema admits the
  catalogs only on the multi-step arm (as "Workflow-only keys" says), and
  `copyAuthoredInlineDefinition`'s single-step allow-list matches it.
- **Dry Run `--json` gains an additive nested-preview field (pass 5).** "CLI and MCP" says no
  new `--json` fields, but I3's nested entry has to reach the JSON preview to be rendered by
  the CLI and dashboard from one payload. It is additive within the current envelope version
  and only appears for a sub-workflow step, which is unreleased.
- **Harness choice after rounds 3–4 (pass 5).** Codex `gpt-6.1-terra` delivered only partial
  subsets on the three broadest steps; round 5 gives the broad cross-layer steps to Claude
  models and keeps Codex for the narrower ones.
- **The multi-step editor notice stays plain text (pass 5).** The interim constant is gone;
  the step editor's "read-only here" wording lives in `StepEditor.tsx` until Phase 3 replaces
  that branch with the source switch.
- **Empty inline definition is a load-time error (pass 6).** Round 5 found that `steps: []`
  is rejected when the file loads (and when a run holding it is reloaded), with the existing
  "No steps found" message, before launch preflight. That is kept; the Phase 3
  acceptance check now says a name-only first edit saves and then fails validation with that
  message. The Phase 3 editing round must make the projection commit accept it.
- **The `launchContext` field lands with I9 resolution (pass 6)**, not with Phase 2,
  because the parent scope is its first consumer. Phase 2 adds the readers for replay,
  preview and direct continue of source/trust fields.
- **The acceptance audit is split by section (pass 25).** Round 24's single audit step on
  Codex (`gpt-6.1-terra`) checked 9 of 59 claims and added no tests. Round 25 gives each
  step one or two acceptance sections, puts the two broadest on Claude, and defines
  `proven` as a cited test whose assertion checks the claim, so a nearby test name is not
  enough.
- **History slice audit on Claude (pass 26).** Codex (`gpt-6.1-terra`) again left most of
  its audit rows unchecked, so round 26's two steps run on Claude Sonnet.
- **Nested move/replace acceptance check rewritten (pass 26).** The check said a moved or
  replaced nested step "can't attach unrelated history", which the accepted I10 trade-off
  (positional identity, no fingerprints) contradicts. It now asks that the remap stays
  inside the same parent step's child lineage and that the lineage name follows the latest
  definition.
- **Accepted from the pass 27 Playwright review.** **Refresh from X** appears only once a
  copied step is queued, because provenance is recorded when the step is saved (round 22);
  a copied step is labelled from its inline summary ("Inline workflow: N steps"), not the
  source workflow's name; an extracted file keeps the copied root's `name`, so two
  workflows can share a name (names are not unique anywhere else either).
- **Inline-definition error wording** no longer says "single prompt or script step";
  fixed in round 24 (~d84d40114).
- **Accepted from round 6 (pass 7).** An ad-hoc promoted group's adopted anchor computes its
  parent scope while still sequential, so its `timelineCutoff` can be slightly earlier than
  its siblings' (same `queueBoundary`); harmless, since nothing in the group is visible to
  any of them. A missing parent manifest at launch omits `parentScope` but still writes the
  rest of `launchContext`; the resolver treats that as unavailable, as the plan requires.
  Dry Run with no run returns no parent items rather than throwing.
- **I5 split from I10 (pass 7).** The child-lineage index and start reservation move to
  round 8 so the step keys they depend on land and get reviewed first.
- **Positional IDs are assigned at child load, not in the launcher (pass 8).** I10 (2) says
  "the launcher assigns"; round 7 did it in `WorkflowInstance`'s two load paths whenever a
  parent link is present, because that is where the parsed definition exists before the
  working file is written. Same effect, accepted. A continuation reload keeps the IDs already
  in the run file, since `withPositionalStepIds` never overwrites an existing ID.
- **Open question for Nathan (pass 8): the dashboard prior-context preview now follows the
  client's viewed run** rather than the bound instance's queue (round 7, step 2). That is what
  I9 needs and also changes local `$previous`/`$step:` previews when viewing an older run.
  This looks like the intended behaviour; say so if not.
- **Accepted from round 8 (pass 9).**
  - Incomplete-allocation recovery in `resolveChildLineage` is process-local (a pending map):
    it covers a failed index publish or a retry in the same process. A crash between the
    child's descriptor write and the index publish leaves an unreferenced child lineage, and
    the next launch allocates a new one. Recovering that without scanning would need a durable
    pending marker on the parent; not worth it for a rare orphan.
  - The busy check reads only the child lineage's latest run, and any active state there
    (including a RUNNING run left without a lock by a crash) refuses a newer parent's launch
    until that child is continued or stopped. Direct continue (round 9) is the way out; the
    refusal names the child lineage key.
  - A child launch whose parent has no lineage descriptor now fails. Every real parent run has
    one; only a test fake lacked it.
  - The CHANGELOG line went under **Added** (folded into the unreleased sub-workflow entry),
    not **Changed**, because sub-workflow steps are unreleased.
- **Seeded Re-run of a child run (pass 9, to settle in round 10).** `seedNewRun` makes a root
  run in the child lineage, so it has no `parentRun`/`launchContext` and falls back to the
  descriptor's latest `originalFile` (which may now name a different file than the run it
  re-runs). Proposed: the seeded run copies the source run's `sourceDefinitionPath` and
  `trustIdentityPath` (not `parentRun` or `parentScope`), and is refused for an imported run.
- **Open question for Nathan (pass 9): `launchContext.trustIdentityPath` is read back from
  the run's `manifest.json`.** In workspace state mode an agent with write access to
  `.ctrlyoke/.runs` could point it at a trusted file. That is the same exposure the
  descriptor's `originalFile` already had, so nothing regressed, but manifests have no
  definition anchor. Should `launchContext` be anchored like definitions are? Not blocking.
- **Accepted from round 9 (pass 10).**
  - `recentWorkflows` stays a flat list; a child row carries `parentLineage` and the client
    nests it. Single-row pushes (`RECENT_WORKFLOW_UPDATED`) and every lookup of the displayed
    lineage keep working, and the "waiting on a terminal" signal only exists client-side. The
    bubbled badge sits on the disclosure header under the parent row.
  - `ctrlyoke history --json` stays a flat array plus an optional `parentLineage` per row
    (additive); text output indents.
  - I7's CLI form is `ctrlyoke continue --workflow <key> --run <ref>`; `run` has no `--run`.
    The plan's "`ctrlyoke run --run`" wording means that command.
  - A D6 reattach now also takes the runner lock before it changes the run, which closes the
    direct-continue race.
  - Trash holds the parent descriptor lock only while collecting and checking liveness, not
    during the moves; launch-side failures close the race. An interrupted tree trash recovers
    as separate workflows (wording only, no data loss).
  - Retention protection covers pruning only; an explicit delete of a child run is allowed and
    leaves D12a's unavailable state. A parent that stays stopped pins its child run past
    `runs.maxRuns`.
  - A directly continued child with its **own** worktree reuses that worktree; if it is gone it
    is recreated from the workspace checkout, not the parent's recorded checkout. Accepted:
    the child's own worktree `base` decides its content, not the source checkout.
- **Seeded Re-run of a child run (pass 10, settles pass 9's proposal).** Adopted as proposed:
  the seeded run records a `launchContext` copied from the source run's source base and trust
  identity only (no `parentRun`, no `parentScope`), so it runs as a top-level run of the same
  definition; an imported source run refuses. Queued in round 10.
- **Root-lineage promote-before-lock ordering is out of scope (pass 10).** Round 8 deferred
  `RunBundleExporter` provenance and the dashboard fresh-start Re-run, which promote a draft
  before taking the runner lock. Only a child lineage has a second launcher (a newer parent)
  racing for its draft, and that path was reordered. Not part of this plan.
- **The Phase 3 design step writes a separate document (pass 10).** Only the orchestrating
  pass edits this plan, so round 10's design step writes
  `dev/implemented/INLINE_WORKFLOW_PROJECTION_DESIGN.md` and pass 11 reviews it and folds the
  decisions in. It changes no code, so it has no test gate.
- **Phase 3 design adopted (pass 11).** `dev/implemented/INLINE_WORKFLOW_PROJECTION_DESIGN.md` is
  the implementation design for rounds 11–13; where it and this plan disagree, the amended
  plan sections win. Amendments folded in:
  - **A. No projection lineage on disk.** Opening a projection must already render, preview
    and complete from memory, and only four surfaces read a definition from disk, so a disk
    mirror would add a second revision to keep in step, write-order rules, listing filters
    and a sweep for no gain. Projections are in-memory per-client sessions with an `INLINE`
    view address. **Nathan: say so if you want the on-disk lineage back.** Round 11's session
    work is needed either way, so nothing queued is wasted.
  - **B. Undo:** per-frame client epochs with one appended entry per ancestor; undo inside a
    projection never removes its own wrapper.
  - **C/D. Test run carriers:** `launchContext.referenceParent` (level-1 frame on a RUN base
    only) and `launchContext.testIsolation`.
  - The design's open questions, decided: working files load an empty inline definition with
    a diagnostic, while authored-file load and launch keep "No steps found" (consistent with
    the pass-6 decision); the serializer keeps the single-step shorthand when the result
    still fits it, so MCP lanes stay lanes; a foreign reorder at an ancestor level closes
    deeper frames instead of following the step.
- **Open question for Nathan (pass 11): `ctrlyoke history --include-tests`.** Test lineages
  are hidden from the default listing (exact keys still work). An additive flag to list them
  can be added in the Test-run round if wanted. Not blocking until then.
- **Accepted from round 10 (pass 11).**
  - Append-and-continue's pre-check (`assertChildRunContinuable`) is not atomic with the
    claim. If another owner takes the lock in between, the appended steps stay on a run that
    then refuses to continue. The claim stays authoritative and the steps are ordinary
    pending steps, so a later continue runs them.
  - If a tree trash's rollback itself fails, `trashLineage` commits what moved as one entry
    and logs it. Two consecutive filesystem failures are rare, and nothing is lost: the moved
    lineages are restorable.
  - A seeded re-run's `$parent:` reference reports parent output unavailable: the run has no
    `parentScope`, and it runs as a top-level run.
- **Accepted from round 11 (pass 12).**
  - The `inline` dispatch arm takes the INLINE address and mutation and reaches the session
    queue through `InlineProjectionService.applyEdit`, not a bare `PromptQueue` parameter.
  - A commit reconciles the client's expected revision through the author ledger, because
    undo/redo commits steps, name and properties from one message. Round 12 adds the session
    revision check on top; the ledger alone let a stale session overwrite another client.
  - Any view-address move away from a projection drops the client's frames when they are next
    read. A reconnect replay therefore drops frames until round 13's `READY` restore.
  - Continue and seeded re-run of a run holding `steps: []` stay strict (an integration test
    pins it); only opening, restoring and auto-loading are lenient. A plain Run of such a
    draft fails at that step's child launch, not before the run starts. Acceptable: the
    acceptance check only requires that it fail validation.
  - A failed first write under a new, unaddressed workflow leaves the empty top-level draft
    that `ensureEphemeralWorkingFile` created. Harmless (it is the draft the user was
    building); not rolled back.
  - `INLINE_PROJECTION_FRAMES_COMMITTED` is a new host-to-client message carrying each
    frame's real address after a lazy first write; the design had no wire shape for it.
  - On a draft base, the parent's `STEPS_EXTENDED` broadcast still reaches a client inside a
    projection, because the client stays bound to the parent instance. Round 13's webview
    work must ignore parent broadcasts while frames are open.
- **Accepted from round 12 (pass 13).**
  - A committed inline edit is checked against the session's `baseRevision` (what the edit
    was staged on), not the client's `expectedDefinitionRevision`. Same-host clients are
    re-projected by `refreshLinkedViewers` after every commit, so a revision conflict now only
    comes from an out-of-process write or a race with a queued re-resolution.
  - A `finalStep` replacement is built from the on-disk final step read under the lock, as
    the queue-step branch already was.
  - A moved positional segment is detected by comparing step kind and name at and before the
    open position. Two unnamed inline wrappers swapped by another client cannot be told
    apart (the projection follows the wrong one), and renaming an ancestor-level step closes
    deeper frames. Accepted: positional IDs exist only inside child definitions, and the
    level-1 segment is a stable step key.
  - A started wrapper whose child has not launched yet is read-only with no link (a third
    reason beside the design's two). Opening a new inline workflow inside a read-only stack
    is refused.
  - Child-run lineage for the read-only link comes from the wrapper's
    `_runtime.childWorkflowKey` first, the descriptor's `childLineages` second.
  - Dry Run from a projection is a `WORKFLOW_ACTION_FAILED` reply until round 13 adds the
    nested preview; non-projection surfaces keep their legacy fallbacks.
  - Runs written by another process do not trigger re-resolution (the next trigger or commit
    catches up); runtime-only writes with no queue event show the read-only link late.
- **Accepted from round 13 (pass 14).**
  - `_runtime.settingsDefaultedKeys` is new: the design assumed it existed. The settings
    backfill writers mark the keys they fill, any explicit write unmarks a key, and promotion
    and seeded re-runs carry the list. It is an additive optional runtime field (no schema
    bump). Files written before it have no list, so their root keys show as "from parent".
  - The inherited layer lives in `settingsStore` (its resolvers read it), not `uiStore`.
  - Leaving the last frame is driven by the webview: on an empty `frames` list it requests
    the base view itself (or restores the unaddressed workflow's snapshot); a
    `RUN_VIEW_LOADED`/`INIT` while frames are open clears them locally.
  - The commit-failure state survives the host's immediate re-publish and clears on a later
    view with a higher base revision (or on dismiss).
  - The post-commit view carries every ancestor level's whole flat definition
    (`ancestors`), not just the new wrapper: a lazily created wrapper has no step in the
    parked copy to replace.
  - Browser-history Back to a deeper chain than the one open lands on the base; only `READY`
    reopens chains. The breadcrumb's root reads "Parent" (the parent's name is in its tooltip
    and the tab title).
  - "Reset all to defaults" inside a projection clears every key instead of writing settings
    values. The commit-failure banner has Dismiss only, no Retry.
- **Harness choice after round 13 (pass 14).** Codex `gpt-6.1-terra` again landed only a
  sliver of the broad UI step (the step editor) while the Claude steps landed in full. Broad
  cross-layer or UI steps go to Claude; Codex gets narrow, well-specified steps.
- **Accepted from round 14 (pass 15).**
  - The inline queue arm skips the draft path's max-steps check, like the other inline arms;
    round 15 step 1 confirms the parent's commit validation bounds it.
  - A prompt-editor insert while an inline wrapper is open in the step editor turns it into a
    plain prompt step, as it already did for a file wrapper.
  - Dry Run inside a projection previews the parent-checkout placement; Test run will
    substitute the isolated placement (a code comment marks the spot).
  - The commit-failure banner's shipped wording ("apply it again") replaces the design's
    Retry; the docs describe the shipped text.
  - Undo at the parent level of a lazily created wrapper removes the whole wrapper in one
    step: its creation is that level's one entry.
- **Converting a saved queue step to inline (pass 15).** The design's pending open only
  inserts (`{ afterIndex }`) or replaces the final step. Round 15 adds a third placement,
  `{ replaceSegment }` (the same segment form as opening an existing wrapper), whose lazy
  first write replaces that step with the wrapper, revision-checked like any commit, and
  refused once the step has started. Until then the step editor disables New for a saved
  step with a tooltip.
- **Global settings in a projection (pass 15).** Settings, registries and other
  workspace-global messages never touch the bound executor or the parent's definition, so
  they are allow-listed rather than hidden. Workflow-scoped settings already go through the
  projection's property messages.
- **Accepted from round 15 (pass 16).**
  - The design §4 allow-list is now a four-way policy over every handled client message
    (`INLINE_PROJECTION_MESSAGE_POLICY`). The design's message table and lazy-creation section
    still list only the insert and final-step placements; `replaceSegment` (pass 15
    decision) is the third. This plan wins where they differ.
  - A host re-publish of the open level that changes its content (a queue, or another
    client's commit) records one undo entry on the receiving client, by the same content-diff
    rule `STEPS_EXTENDED` uses. Undoing it can therefore revert another client's edit, as it
    can for a top-level workflow today.
  - Crumb labels follow the step's name, else its row summary, so a label can change as the
    level is edited.
  - Dry Run's **Edit inline workflow →** appears only on entries one level below the current
    view, and not for a wrapper flattened through a single-step shorthand. Open the
    intermediate level first.
  - A refused projection message shows a toast; no pending UI state is released, because the
    known hang (global settings) came from a refusal that no longer happens.
- **Test run starts host-first (pass 16).** Round 16 builds test lineages and the launcher
  without any UI or `RUN_INLINE_TEST` message; round 17 adds isolation, the reference
  parent scope and the UI. A launcher with no caller is acceptable for one round because
  its tests drive it directly.
- **Answers from Nathan (pass 16).** These close the open questions from passes 8, 9 and 11.
  - **Prior-context preview follows the viewed run** (pass 8): confirmed.
  - **Anchor `launchContext`** (pass 9): yes. It lives in each child run's `manifest.json`,
    written once on the child's first manifest write, and holds `sourceDefinitionPath`,
    `trustIdentityPath`, `sourceCheckoutRoot`, `executionRoot`, `executionCheckoutRoot`,
    `ancestorPaths` and `parentScope`. Round 17 adds `testIsolation` and `referenceParent`.
    Proposed shape: record its stable hash beside the run's definition anchor
    (`src/utils/RunDefinitionAnchor.ts`, under the user state home) when it is first
    written. `readChildLaunchContext`/`readRunLaunchContext` compare it, and a mismatched
    or unanchored context (after the baseline) is treated as absent for `RESOLVE`, with a
    log line: the descriptor fallback, no parent scope and no isolation exemption. A
    missing context already degrades that way. Runs recorded before the anchor carry no
    hash, so they are trusted only as the baseline rule already trusts their definitions.
    Queued for round 17.
  - **On-disk projection lineage** (pass 11): Nathan asked what it meant; explained in
    the pass 16 summary. The design first proposed mirroring each open inline workflow as a
    hidden lineage with its own draft file on disk. Amendment A replaced that with per-client
    in-memory sessions that commit straight into the parent's file. That is what shipped, so
    the parent's file stays the only copy. Treated as settled unless Nathan objects.
  - **`ctrlyoke history --include-tests`** (pass 11): test lineages are hidden by default.
    Add the additive flag, plus an optional `testRunOf` on `--json` rows. Added to round 16
    step 3.
- **A Test run never locks its parent (pass 16, from Nathan's question).** It runs a snapshot
  of the committed wrapper chain in its own test lineage with its own runner lock, and has no
  `parentRun`. While it runs, any client, including the one that started it, can still view,
  edit, run, continue or dry-run the parent and edit the projection. Later edits don't
  affect the running test, and the parent's history dropdown does not list it; it appears
  in that projection path's run panel and in `global_status` as "Test run of …". What it
  does constrain:
  - a second Test run of the same path is refused while one is live or paused;
  - trashing the root lineage, Clear all or the last-run delete is refused while a test run
    in its tree is live, the same as for a live child lineage;
  - isolation (I11) keeps it out of the parent's checkout, and running in the workspace
    checkout needs explicit confirmation.
    No indicator on the parent's wrapper row is planned; add one to round 17's UI step if
    wanted.
- **No on-disk projection lineage, confirmed by Nathan (pass 16).** The parent's file is the
  single source of truth for inline definitions; amendment A is final.
- **Descendants of a Test run (pass 16, from Nathan's question).** If you test `child` in
  Parent › child › grandchild, its grandchild step launches grandchild as an ordinary,
  fully executed child run whose immediate parent is the test run. It is not a separate
  test. It still belongs to the test tree: its child lineage hangs under the test lineage
  (hidden, trashed and pruned with it), it inherits `launchContext.testIsolation` (no
  workspace checkout, no reused named worktree, no merge outside the test tree), and its
  `$parent:` reads the test run. Nothing in the real parent's history changes.
- **Test run is kept (pass 16, recommendation; Nathan to confirm).** Nathan asked whether
  it is worth the code. Why keep it:
  - Without it, the only way to execute an inline child is to run the whole parent,
    paying for every AI step before it.
  - Phase 4's Extract to file would be the workaround, at the cost of losing the
    inline-ness.
  - Lineages and filters landed in round 16 (~80e1fed6e) and the launcher is in
    progress, so about one round remains: isolation, reference parent scope, UI, and
    `launchContext` anchoring.
  - `referenceParent` stays: testing a child that consumes `$parent:` output is the
    common case.
    If Nathan says scrap or hide it, round 17 instead leaves Run hidden in projections and
    drops the launcher's caller.
- **Test run UI (pass 16, Nathan).** Required for round 17's UI step:
  - **Run button.** Inside a projection it uses the `codicon-debug-alt` icon (present in
    `@vscode/codicons`), is labelled **Test run**, and has a tooltip saying it runs this
    inline workflow on its own, isolated from the parent run, without changing it.
  - **Labels.** Test runs read **Test run** in the run panel and `… › Test run #N` in the
    breadcrumb; `global_status` already labels them (round 16).
  - **Wrapper-row badge.** In `WorkflowStepItem`'s workflow branch, a wrapper row shows a
    **Test run** badge with the same icon while a test of its path, or of any path beneath
    it, is live or paused. A grandchild test bubbles up to the level-1 wrapper row. The
    badge is clickable and opens that test run as a frame, next to the existing
    `childExecutionState` badge and **Open run** link.
  - **Badge data.** The host derives it from the base descriptor's `testRunLineages` and
    each test lineage's latest run state, and pushes it with the run view so other clients
    viewing the parent see it.
- **Test run kept (pass 17, confirmed by Nathan).** Round 17 builds it.
- **Test runs are ordinary runs to edit (pass 17, Nathan).** A user viewing a test run can
  append, queue and edit its steps exactly as on any run, as its agents can through MCP.
  Only the snapshot's origin is fixed: edits change that test run, never the parent's inline
  definition. Round 16's `assertNotTestLineage` refusal in `prepareDefinitionMutation` was
  removed in review (pass 17), and round 17 step 4 tests both paths.
- **Row and crumb labels (pass 17).** A full inline definition shows its step count (never its
  inner `name`, which can be stale); a single-step shorthand shows its own prompt or script,
  so lanes stay readable in the dashboard, MCP previews and CLI history; an explicit wrapper
  `name` wins in both row and crumb.
- **Accepted from round 16 (pass 17).**
  - `global_status` labels a test run with raw path segments ("Test run of Build › <stepId>
    › p2"): the host has no step names for the path. Round 17's UI shows the real
    breadcrumb.
  - The launcher reads the committed chain through its own `materializeInlineChain`, not
    `InlineProjectionService.materializedPreviewDefinition`, because the latter folds the
    live session.
- **Accepted from round 17 (pass 18).**
  - A Test run with no `base` anywhere branches from the source checkout's `HEAD`, like any
    managed worktree without `base`; the spec's "default branch" wording was changed to say so.
  - Descendants of a Test run keep their authored `keep`; only the test root is forced
    `keep: true` (the spec only forces `merge: false` on descendants).
  - The `… › Test run #N` frame is a client-side trail, because the host clears a client's
    frames on `LOAD_RUN_VIEW`.
  - The webview has no "commit in flight" signal; the button approximates it and the
    host's revision check is the real guard.
- **Codex on broad steps (pass 18).** Both Codex `gpt-6.1-terra` steps in round 17
  (anchoring and parent scope) again landed only small subsets, after long full-suite waits.
  Round 18 gives both carry-overs to Claude and keeps Codex for the bounded fix lists.
- **Codex step size (pass 19).** Codex `gpt-6.1-terra` also stalled on round 18's bounded
  lists (two of seven findings; nothing for the two-item step). Round 19 gives Codex one or
  two small findings per step and tells it to commit before the full-suite run.
- **Hash-less anchors (pass 19).** The hash defends against an edited **manifest** (in
  workspace state mode `.ctrlyoke/.runs` is writable by agents); the anchor lives in the user
  state home, and anything that can rewrite it can forge the hash too. So an anchor without
  a hash (written before hashing, or rewritten by an older ctrlyoke that drops unknown
  fields) is trusted as baseline rather than rejected: rejecting it buys nothing against the
  stated threat and breaks mixed-version use. No anchor-format bump (that would make every
  run the new build touches read-only to released builds). Test run isolation no longer
  follows a rejection; it is derived from the verified context **or** the lineage chain (a
  descriptor whose `testRunOf` is set, or whose `parentLineage` chain reaches one), which an
  edited manifest cannot change. Nathan: say so if you would rather bump the format.
- **Seeded re-run of a Test run (pass 19).** It stays a test (its lineage is the test
  lineage) and keeps the source's `referenceParent`, so `$parent:` reads the same parent run
  and scope as the test it re-runs. Other seeded re-runs keep only source and trust paths.
- **Copy report and refusal (pass 20).** Accepted from round 19's `buildInlineCopy`:
  - A head working file changed outside ctrlyoke is refused (`definitionUntrusted`) rather
    than copied into a definition that will be saved.
  - The report lists all four dropped file-level keys, not only trust roots, and the
    equals-default fallback is marked as guessed (`defaultedKeysInferred`), because a missing
    `settingsDefaultedKeys` can also mean an empty list.
  - The copy carries a `name`: the source file's root name, else the lineage's display name.
  - In the confirmation (round 20), a `noSourceBase` or `outsideWorkspace` unresolvable
    reference has no valid spelling in the target, so Confirm is disabled and the
    references are listed (the spec's "refuse the conversion where no valid spelling
    exists"); a `notFound` path is listed as a warning and the copy may proceed, since the
    source already pointed at nothing.
- **Playwright is the reviewer's job (pass 20).** Queued steps get only the workflow's MCP
  servers, and Playwright is not registered with ctrlyoke, so UI passes in the dev host are
  done by the orchestrator during review.
- **Copy sources (pass 21).** **Copy from existing…** lists `recentWorkflows` minus the
  lineage being edited and minus child lineages (`parentLineage` set): a child's head is a
  run its parent launched, carrying inherited values, not a workflow anyone authored.
  Test lineages are already hidden by the catalog. The host also refuses a self-copy. A
  file source is shown workspace-relative when inside the workspace.
- **Refresh provenance (pass 21; spec "Refresh from source").** The parent lineage's
  descriptor gains an optional, additive `inlineCopySources` map keyed by the wrapper's
  `inlinePathKey` (I10; the same key `testRunLineages` uses), holding
  `{ kind: lineage, workflowKey }` or `{ kind: file, path }` (workspace-relative or as the
  step wrote it). The webview's step save carries the copy source of a confirmed copy; the
  host records it only after the save commits, and removes the entry when that wrapper is
  saved as a File step or with a definition that did not come from a copy or refresh.
  Edits inside the projection keep it (they are the "local edits" Refresh confirms
  replacing). Refresh reuses `COPY_INLINE_DEFINITION` and the same confirmation, adding a
  "replaces the inline workflow, including edits since it was copied" line, and applies
  through the draft like Copy, so undo and the revision check are the normal ones. No
  descriptor schema bump: the field is optional and older readers ignore it.
- **Extract never bakes host values (pass 22).** Round 21's Extract took "don't compare
  against today's settings" to mean no fallback for a working file without
  `settingsDefaultedKeys`, so pre-record drafts baked the user's settings. Extract uses the
  same `withoutSettingsDefaults` fallback as Copy (dropped keys listed as guessed). CLI
  `--var` values: `mergeCliVarsIntoWorkflow` records the merged names in the working root's
  `_runtime.cliVarNames` (additive `_runtime` bookkeeping, stripped from authored output like
  the rest of `_runtime`), and Extract excludes them. For an older working file with no record
  whose lineage has an existing `originalFile`, inherited vars come from that file's authored
  `vars` (a name absent there is dropped and listed); a dashboard-only lineage cannot have
  CLI vars.
- **Copy provenance and undo (pass 22, accepted).** Only step saves update
  `inlineCopySources`; undo, redo, MCP and CLI edits do not. After undoing a copy the card can
  still offer **Refresh from X** for a hand-written definition. Accepted: Refresh always
  confirms replacing the current definition, so nothing is lost silently, and keeping the
  record in step with undo would need a revision-indexed history of it. A stale entry for a
  step converted to prompt or script stays hidden (the reply requires an inline wrapper).
- **Queue entry points (pass 22; cleanup 3).** **Queue as Sub-workflow…**, **Queue Workflow
  to Run Next…** and **Run Workflow Alongside Current Step…** (New menu and workflow
  controls) first open a webview chooser in both the panel and the hosted browser: the
  project's workflows (the same list as **Copy from existing…**: `recentWorkflows` minus the
  viewed lineage and child lineages) and **Browse for a file…**, which continues to the
  existing file pickers unchanged. Picking a workflow sends `COPY_INLINE_DEFINITION` for the
  captured view address, shows `InlineCopyConfirmModal` with the same report and refusal
  rules, and Confirm sends `APPEND_INLINE_SUB_WORKFLOW` with the definition, position,
  mutation and `inlineCopy`. The host appends one sub-workflow step whose `workflow` is the definition
  (name from the copy), through the same append path, validation, revision check and
  `parallelWithCurrent` rules as a file sub-workflow append, then records the copy source for
  the new step's key. The workspace viewer's file menus and the VS Code Explorer command
  start from a file and stay file-only.
- **`cliVarNames` is always recorded (pass 23; amends "Extract never bakes host values").**
  "No record" must mean "written before the record existed", so every root working file the
  loader creates, and every new run built from one, writes `_runtime.cliVarNames`, as `[]`
  when no `--var` was given. Only a file with no `cliVarNames` key at all takes the
  original-file fallback. Writing a var name in the dashboard (or MCP/CLI edit of `vars`)
  removes it from the list, as an explicit write does for `settingsDefaultedKeys`. Extract
  lists the CLI-supplied names it left out (names only, never values) in the report, and
  Copy's head fallback excludes the recorded names too. Released 0.2.0 working files have no
  record, so an Extract from such a run takes vars from its original file and lists the
  names it dropped; accepted, since the report shows it.
