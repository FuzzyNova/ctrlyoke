# Condition pickers no longer offer "Manage presets…"

- **Found:** 2026-12-10 by the Large Spec Loop orchestrator (built-in presets improvements, round 2 audit)
- **Area:** `src/ui/webview-react/components/shared/ConditionSourceSelect.tsx`
- **Resolution:** as designed. The always-visible **Manage presets** link under each condition picker (`ManagePresetsLink` in `WorkflowPropertiesPanel.tsx`) already gives the shortcut; the in-list entry only exists for an empty list and stays for that case.

## Symptom

The condition pickers in the workflow properties panel (pre-condition and end condition)
never show the **Manage presets…** entry, so there is no shortcut from a picker to the
condition preset library any more.

## Steps to Reproduce

1. Open any workflow in the dashboard and expand the workflow properties panel.
2. Open the Pre-condition or End condition picker.
3. The list shows the built-in presets but no **Manage presets…** entry.

## Root Cause

`ConditionSourceSelect` adds the entry only when no preset fits the field
(`fitting.length === 0`, around line 145). Before the built-in presets improvements, the
only built-in was `committed` (end condition only), so the pre-condition picker of a
workflow with no presets of its own showed the entry. The built-ins now include
`clean-tree` and `no-git-operation` (pre-conditions) besides the end-condition presets,
so every picker has a fitting preset and the entry is never added.

## Suggested Fix

Decide whether **Manage presets…** should always be offered when `onManagePresets` is
passed (move the push out of the `fitting.length === 0` branch, after the preset options),
or whether its disappearance is acceptable because the Settings page still reaches the
library. If it should always show, update `ConditionSourceSelect.test.tsx` and the
`onManagePresets` doc comment.
