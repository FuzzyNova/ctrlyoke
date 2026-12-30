# Post-Send "Workflow Value" Toast Plan

**Status:** Rejected (2026-12-29). The edit pencil it would point to has shipped, and there
is no sign that users miss it. Split from §4 of
`dev/implemented/INHERIT_ROW_EDIT_WORKFLOW_VALUE_PLAN.md`, which shipped the "Prompt …" popup
headings, the Inherit-row **Edit workflow value** pencil, and the workflow harness icon on the
Workflow Properties entry points. Read that spec first.

## Idea

After a send, if the step's harness or model differs from the workflow's effective value, show a
toast: "Sent to **Codex** for this step only. New prompts use **Claude Code**, the workflow's
harness." Its action is **Edit workflow value**, which does what the pencil does
(`useOpenWorkflowValue(DRAWER_PAGES.HARNESS)` in `hooks/useOpenWorkflowValue.ts`).

This reaches users who never open a footer popup a second time.

## Constraints

- Fire only for harness and model, so users who set other step values on purpose are not nagged.
- Use a `dedupeKey`, and stop after a few appearances or offer "Don't show again".
- Compare against the same effective workflow harness the entry points show
  (`useWorkflowEffectiveHarness`).
- For a read-only workflow, the action reads **Show workflow value**, as the pencil does.

## Open question

Whether to build this at all. Decide after seeing whether the pencil and the "Prompt …" headings
are enough on their own.
