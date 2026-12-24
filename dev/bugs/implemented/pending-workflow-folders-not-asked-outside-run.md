# Sub-workflows, `rerun`, `continue`, and `append` Never Ask About a Workflow's Pending Folders

- **Found:** 2026-12-23 by the review of `TRUSTED_ROOTS_USER_AGENT_SPLIT_PLAN.md`
- **Area:** `src/core/SubWorkflowStepRunner.ts`, `src/cli.ts`
- **Resolution:** fixed in this commit. `rerun`, `continue`, and `append` ask like `run`; a sub-workflow warns on its step instead of failing, so released behavior keeps working.

## Symptom

A workflow that lists a folder in `trustedExternalRoots` normally stops before
its first step until the folder is approved. In three cases it starts without
asking, and its agents silently work without the folder:

- a sub-workflow file started by a `workflow` step;
- `ctrlyoke rerun`;
- `ctrlyoke continue` and `ctrlyoke append`.

The folder is withheld, never granted, so this is a usability bug and not a
leak. It is easier to hit when `defaults.trustedExternalRoots` is a list or
`null`, because a folder the user only trusts for opening then needs approval.

## Steps to Reproduce

1. Set `defaults.trustedExternalRoots` to `null`.
2. Create a child workflow file that lists an outside folder nobody approved.
3. Run a parent whose `workflow` step uses that file.
4. The child runs. Its harness does not get the folder, and nothing says so.

## Root Cause

`workflowExternalRootsTrustRequest` in `src/cli.ts` is used only for the `run`
operation and `--dry-run`. The other operations call `WorkflowInstance`
directly, so they also skip
`WorkflowOrchestrator.assertNoPendingWorkflowExternalRoots`, which guards the
dashboard. `SubWorkflowStepRunner` has no pending-folder check
at all.

Also check the identity in managed worktrees: a file child's
`trustIdentityPath` is `snapshot.sourcePath`, which is resolved in the parent's
execution checkout. An approval given for the file in the main checkout may
therefore not match there.

## Suggested Fix

Use the same trust request for `rerun`, `continue`, and `append`. For a sub-workflow, map
the child's identity back to the main checkout first. Then decide whether an
undecided folder should fail the step or only add a warning to the run's
timeline. Failing it changes released behavior, so it needs a **Changed** entry.
