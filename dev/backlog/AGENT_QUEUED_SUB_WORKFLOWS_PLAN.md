# Agent-queued sub-workflows: loops beside lanes

**Status:** backlog (planned 2026-12-07). Builds on agent-queued lanes
(`docs/workflows/sub-workflow-steps.md#agent-queued-lanes`) and step presets.
Interacts with `STEP_PRESET_REFERENCES_PLAN.md` and
`UNIFIED_PRESET_LIBRARY_PLAN.md` (see [Ordering](#ordering)).

Let an orchestrator queue a **whole sub-workflow** (typically another
orchestrator loop) for one body of work, with its own variables and in its
own worktree, beside ordinary lanes and steps:

```json
{
  "steps": [
    {
      "parallel": [
        {
          "preset": "spec-loop",
          "params": { "spec": "dev/backlog/A.md" },
          "worktree": { "use": "loop" }
        },
        {
          "preset": "spec-loop",
          "params": { "spec": "dev/backlog/B.md" },
          "worktree": { "use": "loop" }
        },
        {
          "prompt": "Rename the shared helper …",
          "worktree": { "use": "lane" }
        }
      ],
      "failFast": false
    }
  ],
  "position": "end"
}
```

## Problem

A top-level orchestrator given three specs can't hand each spec to its own
loop. What exists today:

- **Lanes are one session each.** `append_step` turns `worktree: { use }` into
  an inline single prompt step. Nothing an agent queues can review and re-queue
  its own work.
- **`append_step` refuses a workflow file or a `type: workflow` step.** A
  sub-workflow reaches the queue only through a step preset of type
  `workflow`.
- **A workflow step preset can't take params**
  (`materializeStepPreset`, "a workflow step preset cannot declare params"),
  so one preset can't be pointed at different specs.
- **`worktree` is refused on a non-prompt preset**
  (`materializeMcpStepPreset`), so the agent can't choose where the loop runs.
- **A file child can't receive values from its parent.** It uses its own
  `vars`. Only a host-level `--var` reaches it, and that gives every child
  the same value.

Today's workaround is static: copy the loop file once per spec, set a root
`worktree` in each copy, and author a parent with a `parallel` group of file
children. That works, but the orchestrator can't decide the split, interleave
loops with lanes, or add a loop for a spec it discovers mid-run.

## Goals

- An author declares a loop once (one workflow file plus one step preset). An
  orchestrator queues it per body of work, with values and a worktree.
- Loops and lanes mix freely in one parallel group and across rounds.
- Nothing an agent sends can introduce a script, or put agent text into a
  shell command.
- Each child loop stays isolated: its own run, worktree, MCP scope and final
  step.

Non-goals: agents queueing arbitrary workflow files, queueing a template by
id (see [Open questions](#open-questions)), editing a child loop's queue from
the parent.

## Decisions

1. **Passing values to a file child: `childVars` on a workflow step.**

   ```yaml
   - type: workflow
     workflow: loops/spec-loop.ctrlyoke.yaml
     childVars:
       specFile: dev/backlog/A.md
   ```

   - The field is valid only when `workflow` names a file. An inline
     definition already has its own `vars`. The name is not `vars` because
     the single-step inline form (`workflow: { type: workflow, workflow:
path, vars, worktree }`) already uses root `vars` for the wrapper's own
     variables. Both keys appear together in decision 4's lane shape.
   - Values are substituted in the **parent's** context first (so
     `{{parentVar}}` works), then override the child file's `vars` defaults.
   - A host-level `--var` still beats them, matching the existing rule that
     host values beat every authored value. Document that a parent meant to
     fan out over a variable must not be run with that same `--var`.
   - A name the child file doesn't declare in `vars` is an error. It is
     reported when the file is read, which is preflight for a parallel group
     and append time for MCP, so a typo fails early instead of leaving the
     child's prompt with a raw `{{specFile}}`.
   - The recorded copy of the file (`resolvedWorkflow`) is unchanged; the
     values live on the step, and the launcher applies them.

2. **Workflow step presets may declare params.** A param is substituted, with
   the existing `{param}` pattern, into the preset step's `name` and the
   values of its `childVars`, and nowhere else. The `workflow` path stays
   exactly as the author wrote it, so the set of files an agent can launch is
   the set the author put in presets. That keeps the existing guarantee that
   agents only queue what the workflow defines.

   ```yaml
   stepPresets:
     spec-loop:
       description: Implement one spec end to end in its own review loop
       params:
         spec: { description: Workspace-relative path to the spec }
       step:
         type: workflow
         name: "Loop: {spec}"
         workflow: loops/spec-loop.ctrlyoke.yaml
         childVars:
           specFile: "{spec}"
   ```

3. **Agent-sourced values never reach a shell.** A `childVars` value that
   came from an MCP param is recorded on the step as agent-sourced
   (`mcpLiteralVarKeys`, the counterpart of the existing `mcpLiteralEnvKeys`).
   In the child:
   - The value may be substituted into prompt text, `name`, `@`/`#` reference
     paths, and environment values (`CTRLYOKE_VAR_<NAME>`).
   - Substituting it into any field the shell parses fails the child at
     launch, naming the field and variable. That covers `script` of a script
     step or condition, `hooks[].command`, `worktree.setup`, and
     `additionalArgs`. Scripts read it from `CTRLYOKE_VAR_<NAME>` instead,
     quoted, as condition-preset params already do.
   - The marker survives the recorded copy, a rewind and Continue. A value an
     author writes into `childVars` by hand is not marked.

4. **A worktree for a workflow preset wraps it, like a prompt lane.**
   `append_step` with `{ preset, worktree }` on a workflow preset stores:

   ```yaml
   type: workflow
   name: "Loop: dev/backlog/A.md"
   workflow:
     worktree: { mode: managed, merge: true, setup: npm ci } # preset copy
     type: workflow
     workflow: loops/spec-loop.ctrlyoke.yaml
     childVars: { specFile: dev/backlog/A.md }
   ```

   - This is the existing single-step inline form, so the launcher, preflight,
     merge rules and `mergeOutcome` reporting need no new code path. The
     wrapper is the worktree child; the file runs inside it as its child.
   - **A file that declares its own `worktree` (managed or named) is refused
     with `worktree`**, naming the conflict. Otherwise the loop would nest a
     second worktree inside the lane's. Without `worktree` the preset step is
     queued as written and the file's own setting applies. Docs recommend
     loop files leave `worktree` unset and let the queuer choose. This
     reverses today's static recipe of putting `worktree` in each copy.
   - The lane-shape rule ("an inline prompt step with a managed or named
     worktree and no `onFail` counts as a lane") gains a second shape: an
     inline workflow step naming a file, with such a worktree. `workflow_status`
     lists it with its child, branch and merge result as it does for lanes, and
     the merge preflight, named-branch collision checks and missing-end-condition
     warning apply unchanged.
   - `edit_step` on a pending loop lane can switch its worktree preset or
     clear it (unwrapping to the preset's step). Changing params means
     `remove_step` plus `append_step`: params are baked in at queue time.

5. **End conditions.** A loop's commit discipline belongs to the loop file
   (its own final step's `committed` gate), not to the wrapper. The
   `append_step` warning about lanes without an end condition is skipped for
   loop lanes whose file has a final step with an end condition, and still
   given otherwise.

6. **MCP scope is unchanged.** A child loop's harness launches get their own
   ctrlyoke server pinned to the child run, so its `append_step` grows its
   own queue. The parent orchestrator can already read a descendant with
   `run: { child }`. Its guidance says not to append into a child loop's
   queue: the child's final step owns that plan.

7. **Concurrency stays per level.** `queue.maxParallelSteps` caps each group,
   and each child's groups apply it again, so three loops each running four
   lanes can mean twelve sessions at once. No new cap in this plan; docs and
   the orchestrator guidance call out the multiplication and point to
   `usageGuard`. See [Open questions](#open-questions).

## Schema

Check `git tag` first; as of 2026-12-07 the latest tag is `v0.10.0`. Both
changes are additive.

- `SubWorkflowStep.childVars`: a string map. Allowed only when `workflow` is a
  string; the schema expresses it with an `if/then` on `workflow`'s type.
  `VarSubstitutionPolicy`: its values are substituted in the parent (Dispatch
  class, like `steps[].prompt`); its keys are not.
- `$defs/stepPreset`: drop the "workflow presets cannot declare params" rule;
  describe where a workflow preset's params are substituted (decision 2).
- Run files: `mcpLiteralVarKeys` on the step, additive within the run file's
  `schemaVersion`.
- `npm run schema:update` for the generated outline, descriptions and
  reference docs.

## Stages

### Stage 1: `childVars` (authored)

1. Schema, types (`SubWorkflowStep.childVars`), `npm run schema:update`.
2. `SubWorkflowLauncher`: substitute values in the parent's variable context,
   then merge them into the child's effective vars below host `--var`.
3. Validation at file read (append, preflight, launch): unknown names, and
   `childVars` on an inline definition.
4. Dry run and the step editor's File form: show and edit `childVars`; the
   Dry Run preview shows the child's effective values.
5. Tests: precedence (child default < `childVars` < host `--var`), parent
   substitution, unknown-name error at preflight, Continue and rewind keep
   the values, recorded-copy behavior unchanged.
6. Docs: `docs/workflows/sub-workflow-steps.md` ("Which workflow settings
   apply" and the Fields table), `docs/workflows/variables.md`.

### Stage 2: params on workflow presets, and the taint rule

1. `materializeStepPreset`: substitute params into `name` and `childVars`
   values; record `mcpLiteralVarKeys` when the caller is MCP.
2. Launch-time check in the child: an agent-sourced var substituted into a
   shell-parsed field fails the launch (decision 3). Single-source the list
   of shell-parsed fields from `VarSubstitutionPolicy` rather than a second
   list.
3. Dashboard **Add step** menu: params prompt for workflow presets, as for
   prompt presets.
4. Tests: substitution sites, the path is never substituted, the taint
   failure names field and variable, an author-written value is not tainted.

### Stage 3: MCP

1. `materializeMcpStepPreset`: accept `worktree` on a workflow preset that
   names a file; wrap it as in decision 4; refuse it when the file declares
   its own worktree, or when the preset's `workflow` is inline.
2. Lane recognition (`mcp-server.ts` lane helpers and
   `ParallelGroupPreflight`): the second lane shape, for `workflow_status`,
   the merge-beside-editor refusal, named-branch collisions, `edit_step`
   switch/clear, and the end-condition warning (decision 5).
3. `workflow_status`: `metadata.stepPresets` already reports `type` and
   `params`; add `workflow` (the file path) for a workflow preset, and
   whether the file declares its own worktree, so the agent can tell which
   presets accept `worktree`.
4. `append_step` `effectiveSettings`: report the loop's file and
   `worktreePreset`.
5. Tests in the MCP server suite: mixed group of loop lanes and prompt lanes,
   refusal cases, edit switch/clear, a loop lane beside a shared-tree member
   is refused under the merge rule.
6. Docs: `docs/reference/mcp-tools.md` (`append_step`, `edit_step`,
   `workflow_status`), `docs/workflows/sub-workflow-steps.md#agent-queued-lanes`,
   `docs/workflows/dynamic-workflows.md`.

### Stage 4: loops that use it

1. A loop file meant to be queued: the yoke/large-spec loop with
   `vars: { specFile: "" }`, `@{{specFile}}` in place of the template
   placeholder, and no root `worktree`. Try it first as a custom workspace
   file under `.ctrlyoke/`.
2. A top-level "program" loop: a final-step-only orchestrator that reads a
   list of specs (a program doc with its own `## Progress`), declares a
   `spec-loop` workflow preset, `loop` and `lane` worktree presets and the
   `committed` condition preset, and per pass queues loop lanes for
   independent specs, prompt lanes or steps for cross-cutting work, and
   integrates on its next pass.
3. `workflow-orchestrator.agent.md`: when to queue a loop vs. lanes vs.
   steps; read a finished child loop's final summary and its spec's
   Progress section (`run: { child }`) to tell "complete" from "blocked on a
   decision"; don't append into a child loop's queue; mind multiplied
   concurrency.
4. Once proven, decide whether `large-spec-loop` ships a queueable variant
   and a built-in program template (`TemplateManager.BUILT_IN_TEMPLATE_IDS`,
   `workflows/manifest.json`, `docs/workflows/templates.md`).
5. CHANGELOG: everything here is new behavior under **Added**.

## Ordering

- Independent of `UNIFIED_PRESET_LIBRARY_PLAN.md`, but if that lands first,
  agents see only the workflow's own presets. That is the rule this plan
  relies on anyway.
- If `STEP_PRESET_REFERENCES_PLAN.md` lands first, decision 4's wrapper
  becomes `workflow: { preset: spec-loop, params: {…}, worktree: {…} }`. That
  plan already allows a reference as a single-step inline root with
  `worktree`. Its expansion rule (decision 3 there) must then include
  `childVars` for workflow presets, from stage 2 here.

## Open questions

- **Template by id.** Queueing `{ template: "yoke-driven-loop", variables }`
  would skip the loop file, but templates instantiate placeholders into an
  authored file, and an inline instance inherits the parent's settings where
  a file child doesn't. Deferred; the preset over a file covers the need.
- **Required vars.** `vars` has no "required" marker, so a loop file
  defaults `specFile` to `""`. Should a child refuse to launch with an empty
  value the file marks required? Probably a small follow-up to `varsConfig`.
- **Run-tree concurrency cap.** Whether to add a cap on concurrent harness
  sessions across a whole run tree, rather than per group.
- **Blocked children.** A child loop that stops on a decision it needs from
  the user completes normally. Should a loop be able to end as "needs input",
  so the parent sees it without reading the summary?
