# workflow_status reports unknown `childRun`/`sessionId` on some lane steps

- **Found:** 2026-12-07 by the orchestrator reviewing round 7 of `dev/implemented/UNIFIED_PRESET_LIBRARY_PLAN.md`
- **Area:** run file `_runtime` on `type: workflow` steps; `$defs/subWorkflowRuntimeMetadata` in `schemas/workflow-schema.json`; MCP `workflow_status` `schemaWarnings`
- **Resolution:** fixed in this commit

## Symptom

MCP `workflow_status` on a run whose queue holds several managed lanes (inline
`type: workflow` steps queued with `append_step` `worktree: { use: lane }`)
returned `unknown-property` warnings for some of them, and not for others queued
the same way:

```
/steps/0/_runtime/childRun   Unknown property 'childRun' …
/steps/0/_runtime/sessionId  Unknown property 'sessionId' …
```

The warnings came for steps 0, 2, 5, 7, 13 and 16 of a 19-step run; steps 1, 3,
4, 6, 8 and the other lanes had none. The run itself worked: every lane completed
and merged.

## What's known

- `childRun` is declared in `$defs/subWorkflowRuntimeMetadata`, so the warning on
  it suggests the step's `_runtime` was validated against another step arm,
  probably because `sessionId` (which a workflow step's runtime doesn't declare)
  made the sub-workflow arm fail first.
- Not yet established: which writer puts `sessionId` on a workflow step's
  `_runtime`, whether it depends on the lane's harness or execution mode, and
  whether the round 6/7 linked-step read boundary (`normalizeParsedWorkingFile`)
  is involved. `workflow_status` reads the run through `getSchemaWarnings` in
  `src/mcp-server.ts` (~1866).

## Next step

Reproduce with a run file holding a completed lane, find the `sessionId` writer,
and either stop writing it on workflow steps or declare it in the schema.
