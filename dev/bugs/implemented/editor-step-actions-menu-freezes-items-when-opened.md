# The editor header's "Step actions" ⋮ menu freezes its items when it opens

- **Found:** 2026-12-09 by bug-hunt final step (pass 16)
- **Area:** `src/ui/webview-react/components/editor/EditorStepActions.tsx` (`openMenu`)
- **Resolution:** fixed in this commit

## Symptom

On a narrow editor header the step actions collapse into a ⋮ menu. The menu's
items are built once when it opens, so changes while it is open never reach it.
Example: open ⋮ on a queued step while the workflow runs. When that step starts
running, "Delete step" stays enabled, where the wide layout's trash icon becomes
disabled with "Cannot delete a step that is currently running". Clicking it sends
`DELETE_PROMPT`, the host's `assertEditableDuringExecution` rejects it, and the
user gets an error instead of a disabled item. The stored `onClick` closures also
keep the step index captured at open time.

This is the same pattern as the already-fixed
`output-overflow-menu-freezes-items-and-stops-pointerdown.md` and
`crumb-and-secret-menus-freeze-items-when-opened.md`, in a file neither covered.

## Steps to Reproduce

1. Narrow the editor so its header collapses step actions into ⋮.
2. Select a queued step of a running workflow and open ⋮.
3. Let the step start running. "Delete step" stays enabled; clicking it errors.

Confirmed with a scratch Vitest test rendering `EditorStepActions` collapsed:
after opening the menu and setting the step to RUNNING, "Delete step" stayed
enabled; closing and reopening showed it disabled.

## Root Cause

`openMenu` (around line 163) copies each action's `disabled`, `title` and
`onClick` into `ContextMenuEntry` objects and stores them with
`setMenu({ x, y, items, label })`. `ContextMenu` renders that snapshot.

## Suggested Fix

Store only the anchor `{ x, y }` in state and build `items` from the current
`actions` during render, as `OutputSectionHeader.tsx` does with `overflowAnchor`.
Test in `src/ui/webview-react/test/components/layout/EditorSection.test.tsx`
("compact header").
