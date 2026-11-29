# Clearing a pre-filled template variable silently restores its default

- **Found:** 2026-11-29 by Copilot CLI (sub-workflow cleanup review; carried over from `WORKFLOW_STEP_PLAN.md` round 11)
- **Area:** `src/core/TemplateManager.ts`, `src/ui/webview-react/components/workflow/TemplateModal.tsx`
- **Severity:** low

## Symptom

A template variable that has a `default` cannot be set to an empty value. The template dialog
fills each field with its default. A user who clears the field on purpose still gets the
default substituted into the created workflow, with no warning.

The case that matters today is the Spec-Driven Loop template's `laneSetup` (default `npm ci`).
Clearing it to mean "no setup in a lane's worktree" still produces `setup: "npm ci"` on the
lane preset, so every lane runs an install the user asked not to run. The variable's
description documents a workaround: edit the created workflow's preset to `setup: ""`.

## Steps to Reproduce

1. New workflow from template → **Spec-Driven Loop**.
2. Clear the **laneSetup** field (pre-filled with `npm ci`).
3. Create the workflow.
4. The created workflow's lane preset has `setup: npm ci`.

## Root Cause

`TemplateModal.tsx:78-79` seeds each field with `variable.default`, so a blank field reaching
the host was cleared on purpose. `TemplateManager.createWorkflow` (`TemplateManager.ts:669`)
then treats any blank or absent value as "not provided":

```ts
if (!provided?.trim() && variable.default !== undefined) {
  withDefaults[variable.name] = variable.default;
}
```

`_templateMeta.variables` has no way to say that a blank value is meaningful, so "cleared on
purpose" and "left untouched" end up the same.

## Suggested Fix

Add an opt-in `allowEmpty: true` to the template variable metadata (`templateMetadata` in
`schemas/workflow-schema.json`, then `npm run schema:update`). Adding an optional field needs no
`schema:bump`. With it:

- `TemplateManager.createWorkflow` substitutes an explicitly provided blank value as `""`, and
  applies the default only when the variable is absent;
- `required` still rejects blank (the two flags are mutually exclusive; refuse both at template
  load);
- set `allowEmpty: true` on `laneSetup` in `spec-driven-loop.ctrlyoke.yaml` and change its
  description from the `setup: ""` workaround to "leave blank for no setup";
- the dialog shows a "(none)" placeholder for an empty `allowEmpty` field, so a blank value
  reads as a choice rather than an omission.

Rejected alternative: treating every explicit `""` as intentional with no flag. Remembered
user and workspace defaults (`TemplateVariableDefaults`), and any caller that sends `""` for
"unset", would then start substituting blanks into templates that expect a value.

Test: a `TemplateManager` unit test where a blank `allowEmpty` variable substitutes `""`, an
absent one gets its default, and a blank non-`allowEmpty` variable still gets its default.
