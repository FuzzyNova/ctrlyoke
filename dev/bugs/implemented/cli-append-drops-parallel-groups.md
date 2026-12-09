# `ctrlyoke append <file>` drops `parallel:` groups, so their members run one after another

- **Found:** 2026-12-09 by Claude (bug-hunt final step, CLI review subagent)
- **Area:** `src/cli.ts` (`parseAppendTail`)
- **Resolution:** fixed in this commit

## Symptom

Appending a workflow file that contains a `parallel:` group runs the group's
members sequentially. Every appended member has `parallelGroupId: null` and the
run file's `parallelGroups` stays `[]`. The command reports success, so nothing
tells the user that the group was dropped.

## Steps to Reproduce

1. Run any workflow to completion with the CLI.
2. Write `addp2.ctrlyoke.yaml`:
   ```yaml
   steps:
     - parallel:
         - { type: script, script: "sleep 1; echo p1" }
         - { type: script, script: "sleep 1; echo p2" }
   ```
3. `ctrlyoke append addp2.ctrlyoke.yaml --workflow <key> --run 1 --json`.
4. Observed: the two members start about 1.1 s apart, one after the other. Both
   have `parallelGroupId: null`. The same group authored in a workflow and
   started with `run` gets a shared group ID, and both members start at the
   same moment.

## Expected

The group is kept and its members run in parallel, as they do when the group is
appended through MCP `append_step`. If the group can't be kept, the command
refuses the file instead of silently running the members in sequence.

## Root Cause

`parseCliPromptFile` flattens groups into `parsed.steps` plus
`parsed.parallelGroups`. `parseAppendTail` (`src/cli.ts` ~2512-2550) passes only
`parsed.steps` on and drops `parsed.parallelGroups`.
`RunContinuationService.appendStepsToRun` (~495-525) already accepts
`WorkflowStep[] | ParallelGroupTopology`, and MCP `append_step` uses that form.

## Suggested Fix

Have `parseAppendTail` return a `ParallelGroupTopology`
(`{ steps, parallelGroups: parsed.parallelGroups }`) for file sources and pass
it to `appendStepsToRun`. Path rebasing (`rebaseWorkflowStepPaths`) and
`applyCliAppendOverrides` stay as they are: they work on the same step objects,
which the group topology refers to by identity or step ID, so check that the
group still lines up with the steps after both calls. Add a CLI append test with
a group, and update the docs if `docs/cli/` describes what `append` accepts.
