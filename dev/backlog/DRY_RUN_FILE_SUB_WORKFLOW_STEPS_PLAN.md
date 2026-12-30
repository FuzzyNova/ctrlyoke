# Dry Run: preview the steps of a file sub-workflow

**Status:** idea, not started (noted 2026-12-29).

Dry Run shows a workflow step that runs a file as one **Runs `<file>`** entry and
doesn't list the child's steps. Inline sub-workflows are expanded. This is
deliberate for the first version (`buildSubWorkflowStepPreview` in
`src/core/ExecutionPreviewService.ts`) and documented under
[Workflow steps](../../docs/guide/dry-run.md#workflow-steps), so it is a missing
feature, not a bug.

Expanding a file child means resolving its own settings, variables, trust, and
worktree as the launch would, so that the preview can't disagree with the run.
Build it if users need to check a file child's prompts before starting the
parent. Update the Dry Run guide with it.
