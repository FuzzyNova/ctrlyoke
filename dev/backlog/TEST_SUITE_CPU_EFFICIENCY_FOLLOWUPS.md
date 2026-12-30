# Test Suite CPU Efficiency Follow-ups

**Status:** Open (split out 2026-12-29 from
[`TEST_SUITE_CPU_EFFICIENCY_PLAN.md`](../implemented/TEST_SUITE_CPU_EFFICIENCY_PLAN.md)).

## Split the slow UI test file

Re-time the UI suite first. If
`WorkflowPropertiesPanelUndoRedo.test.tsx` still sets its wall time, split the
file along its top-level `describe` blocks.

The plan's other leftovers (re-tuning `uiWorkers`, the listed flakes, and the
remaining git spawns) are closed. File a bug in `dev/bugs/backlog/` if a flake
recurs.
