# Remove unused ignores condition presets referenced by the workflow's step presets

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/types/ConditionPresetUsage.ts`, `src/ui/webview-react/components/layout/WorkflowPropertiesPanel.tsx`
- **Resolution:** fixed in this commit

## Symptom

A condition preset that is hidden from agents (`mcp: false`) and referenced only
by one of the workflow's own `stepPresets` is flagged "Nothing uses this
preset", and **Remove unused** deletes it. The step preset is then broken: the
next MCP `append_step { preset: "fix" }`, or inserting `fix` from the
dashboard, produces a step whose `{ use: committed }` names a preset that no
longer exists.

This is the setup the feature invites: hide the raw condition from agents but
expose a step preset that uses it.

## Steps to Reproduce

Executed `countPresetReferences` from the compiled
`out/types/ConditionPresetUsage.js` on:

```yaml
conditions:
  committed: { script: git diff --quiet, usedAs: endCondition, mcp: false }
stepPresets:
  fix:
    step: { prompt: fix it, endCondition: { use: committed } }
steps:
  - prompt: something else
```

Result: `{}`. The dashboard's `unusedConditionNames`
(`WorkflowPropertiesPanel.tsx:~667-688`) is built from this count, so
`committed` is flagged and **Remove unused** removes it.

Step presets saved through **Save as preset** are not affected, because
`captureStepPreset` gives them their own copy of each condition; this hits step
presets written or edited by hand.

## Root Cause

`countPresetReferences` (`ConditionPresetUsage.ts:~74-108`) walks the root
conditions, the queue's steps, parallel members and `finalStep`. It never looks
at `workflow.stepPresets.*.step`. A step preset reference with no carried copy
of its own resolves against the workflow's `conditions` (`carryConditions` in
`StepPresetMaterializer.ts` leaves it "as written"), so it is a real use.

## Suggested Fix

Count `{ use }` references inside the workflow's own `stepPresets.*.step`
(endCondition, preCondition, and script `use`, including a step preset whose
step is a parallel-style or final step if those shapes exist) whenever that
step preset's `conditions` does not declare the name itself. Do it in
`countPresetReferences` (or its caller's input) so rename and reset retention
benefit too. Tests: `src/test/unit/ConditionPresetUsage.test.ts`, plus a case
in `src/ui/webview-react/test/components/layout/WorkflowPropertiesPanelPresetMcp.test.tsx`.
