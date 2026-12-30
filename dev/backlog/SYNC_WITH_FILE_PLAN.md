# Sync with file

**Status:** planned, not started. Small, independent of the sub-workflow plans; can land at
any time.

## Problem

Save writes a workflow back to the file it came from (`descriptor.originalFile`, used as the
default path in `src/ui/WorkflowLibraryHandlers.ts`), but there's no way to go the other way:
after the file is edited outside the dashboard (in the editor, by an agent, by `git pull`), a
top-level workflow keeps the definition it loaded. Inline copies already have this, as
**Refresh from <source>**, driven by the descriptor's `inlineCopySources[inlinePathKey]`
(`InlineCopyProvenance`) and `InlineCopyService`/`InlineCopyProvenanceService`.

## Feature

One **Sync with file** action, offered wherever a definition has a file source:

- **Top-level workflow** whose lineage descriptor has `originalFile`: replaces the editable
  definition with the file's current contents.
- **File child** whose wrapper holds a `resolvedWorkflow` snapshot: include it in
  Sync with file (phase 5 PQ1). Within a run the snapshot is reused, including
  follow-ups; there is no implicit reload. Follow-ups are run-local and Re-run
  of the parent re-reads the file. The future sync report must explain which
  follow-ups would be replaced and follow the new-run rule below.
- **Inline copy** with file provenance: the existing **Refresh from <source>**, renamed or
  aliased so both read the same. Lineage provenance keeps its current wording.

Which definition it replaces follows the existing edit rules: the draft, or an unstarted run.
On a started or finished run it does what **New Run (Don't Start)** does first and syncs the
new run, so history is never rewritten.

Before replacing, show the same kind of report the inline refresh does: what changes (steps
added, removed, edited; settings and variables), and that unsaved dashboard edits are lost.
Confirming applies it as one undoable change.

Where it appears: the workflow dropdown's context menu and the header's file menu next to
**Save**, disabled with a tooltip when the file is missing or unreadable or fails validation
(the validation errors are shown, nothing is applied).

## Open questions

- Should a file change be detected and offered (a "file changed on disk" notice on the draft),
  or only on request? Start with on request.
- CLI: `ctrlyoke` has no draft editing today, so no CLI command at first.
- Should `originalFile` follow Save As? It doesn't today (checked in the code 2026-12-29):
  `handleSaveWorkflow` writes the copy and leaves the descriptor alone, matching the documented
  "Save writes a copy". So after saving to a new path, Sync with file would still read the file
  the workflow was loaded from. Decide whether that is right, or whether Save As should re-point
  the workflow, before building this.

## Tests and docs

Unit tests for the replace/report path on draft, unstarted run and finished run (new run
prepared); UI test for the menu entries and the disabled states. Document under
`docs/guide/dashboard.md` next to Save.
